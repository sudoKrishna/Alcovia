import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { discoverTools, invokeTool } from './tools.ts';
import { ToolError } from './errors.ts';
import { getData, reset } from './data.ts';
import type { Caller } from './types.ts';

const json=(res:ServerResponse,status:number,data:unknown)=>{
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
  res.end(JSON.stringify(data));
};
async function parseJson(req:IncomingMessage):Promise<unknown>{
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>1024*1024)throw new ToolError('invalid_request','Request body too large');chunks.push(chunk);}
  try {return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch {throw new ToolError('invalid_request','Expected JSON request body');}
}
function callerFrom(body:unknown):{caller:Caller;args:unknown}{
  if(!body||typeof body!=='object'||Array.isArray(body)) throw new ToolError('invalid_request','Request must be an object');
  const raw=body as Record<string,unknown>;
  if(typeof raw.caller_id!=='string'||!raw.caller_id.trim()||!['teen','parent','coach'].includes(String(raw.role)) || !raw.args || typeof raw.args!=='object' || Array.isArray(raw.args)) throw new ToolError('invalid_request','Required caller_id, valid role and args object');
  if(Object.keys(raw).some(k=>!['caller_id','role','args'].includes(k))) throw new ToolError('invalid_request','Unknown request fields');
  return {caller:{caller_id:raw.caller_id,role:raw.role as Caller['role']},args:raw.args};
}
export function makeServer(){return createServer(async(req,res)=>{
  try {
    const path=new URL(req.url??'/', 'http://localhost').pathname;
    if(req.method==='GET'&&path==='/tools'){json(res,200,discoverTools());return;}
    if(req.method==='POST'&&path==='/reset'){reset();json(res,200,{ok:true,data:{reset:true}});return;}
    if(req.method==='POST'&&path.startsWith('/tools/')){
      const {caller,args}=callerFrom(await parseJson(req));
      const result=invokeTool(decodeURIComponent(path.slice('/tools/'.length)),caller,args);
      json(res,200,{ok:true,data:result});return;
    }
    json(res,404,{ok:false,error:{code:'not_found',message:'Endpoint not found'}});
  } catch(e){
    const error=e instanceof ToolError?e:new ToolError('invalid_request','The request could not be completed safely.');
    json(res,200,{ok:false,error:{code:error.code,message:error.message}});
  }
});}
if(process.env.NODE_ENV!=='test'){
  try {getData();const port=Number(process.env.PORT??3000);makeServer().listen(port,'0.0.0.0',()=>console.log(`Alcovia tools listening on http://localhost:${port}`));}
  catch(e){console.error(e instanceof Error?e.message:e);process.exitCode=1;}
}
