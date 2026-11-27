import express from "express";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const app=express();
const server=http.createServer(app);
const wss=new WebSocketServer({noServer:true});
const PORT=Number(process.env.PORT||10000);
const users=new Map();
const sessions=new Map();
const events=[];
const clients=new Set();
const authAttempts=new Map();
app.disable("x-powered-by");
app.use(express.json({limit:"16kb"}));
app.use(express.static(path.join(__dirname,"../dashboard")));

function rateLimited(req){const ip=req.headers["x-forwarded-for"]?.split(",")[0]?.trim()||req.socket.remoteAddress||"unknown";const now=Date.now();const item=authAttempts.get(ip)||{count:0,start:now};if(now-item.start>15*60*1000){item.count=0;item.start=now;}item.count++;authAttempts.set(ip,item);return item.count>10;}
function issueToken(username){const token=crypto.randomBytes(32).toString("hex");sessions.set(token,username);return token;}
function passwordHash(password,salt){return crypto.scryptSync(password,salt,64);}
function validCredentials(username,password){return typeof username==="string"&&/^[a-zA-Z0-9_.-]{3,40}$/.test(username)&&typeof password==="string"&&password.length>=10&&password.length<=200;}

app.get("/",(_req,res)=>res.redirect("/dashboard"));
app.get("/dashboard",(_req,res)=>res.sendFile(path.join(__dirname,"../dashboard/index.html")));
app.get("/health",(_req,res)=>res.json({ok:true,app:"AI Firewall v4"}));
app.post("/register",(req,res)=>{
 if(rateLimited(req))return res.status(429).json({error:"Too many attempts. Try again later."});
 const {username,password}=req.body||{};
 if(!validCredentials(username,password))return res.status(400).json({error:"Username must be 3-40 characters; password must be at least 10 characters."});
 if(users.has(username))return res.status(409).json({error:"User already exists."});
 const salt=crypto.randomBytes(16);users.set(username,{salt:salt.toString("hex"),hash:passwordHash(password,salt)});
 return res.status(201).json({token:issueToken(username)});
});
app.post("/login",(req,res)=>{
 if(rateLimited(req))return res.status(429).json({error:"Too many attempts. Try again later."});
 const {username,password}=req.body||{};const user=users.get(username);
 if(!user||typeof password!=="string")return res.status(401).json({error:"Invalid username or password."});
 const actual=passwordHash(password,Buffer.from(user.salt,"hex"));
 if(!crypto.timingSafeEqual(actual,user.hash))return res.status(401).json({error:"Invalid username or password."});
 return res.json({token:issueToken(username)});
});
app.post("/event",(req,res)=>{
 const {token,raw,clean,url}=req.body||{};const username=sessions.get(token);
 if(!username)return res.status(401).json({error:"Unauthorized."});
 const event={user:username,raw:String(raw||"").slice(0,8000),clean:String(clean||"").slice(0,8000),url:String(url||"").slice(0,2000),time:Date.now()};
 events.push(event);if(events.length>5000)events.splice(0,events.length-5000);
 for(const client of clients){if(client.user===username&&client.ws.readyState===1)client.ws.send(JSON.stringify(event));}
 return res.json({status:"logged"});
});
app.get("/events",(req,res)=>{const username=sessions.get(req.query.token);if(!username)return res.status(401).json({error:"Unauthorized."});return res.json(events.filter(e=>e.user===username));});
server.on("upgrade",(req,socket,head)=>{
 const u=new URL(req.url,"http://localhost");const username=sessions.get(u.searchParams.get("token"));
 if(!username){socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");socket.destroy();return;}
 wss.handleUpgrade(req,socket,head,ws=>wss.emit("connection",ws,req,username));
});
wss.on("connection",(ws,_req,username)=>{const client={ws,user:username};clients.add(client);ws.on("close",()=>clients.delete(client));});
app.use((err,_req,res,_next)=>{console.error(err.message);res.status(400).json({error:"Invalid request."});});
server.listen(PORT,"0.0.0.0",()=>console.log("AI Firewall v4 listening on "+PORT));
