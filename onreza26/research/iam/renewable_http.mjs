import {fail} from '../../core/security.mjs';
// No listener, no deployment, no legacy fallback. Caller must attach only to
// a verified isolated target, configure ingress/request timeouts and TLS.
const contentType=/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i;
const errorCode=/^[A-Z][A-Z0-9_]{1,63}$/;
export function createRenewableHttpHandler({gateway,peerFromRequest,enabled=false}){
 if(typeof gateway?.handles!=='function'||typeof gateway?.handle!=='function'||
    typeof peerFromRequest!=='function')throw Error('IAM_HTTP_ADAPTERS_REQUIRED');
 return async(req,res)=>{
  const reply=(status,body,headers={})=>{
   if(res.destroyed||res.headersSent)return;
   res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',...headers});
   res.end(JSON.stringify(body));
  };
  try{
   if(!enabled||!gateway.handles(req.url))return reply(404,{error:'NOT_FOUND'});
   if(req.method!=='POST')return reply(405,{error:'METHOD_NOT_ALLOWED'},{Allow:'POST'});
   if(!contentType.test(req.headers['content-type']??'')||
      req.headers['content-encoding']&&req.headers['content-encoding']!=='identity')fail('IAM_CONTENT_TYPE_INVALID',415);
   const max=typeof gateway.maxBytes==='function'?gateway.maxBytes(req.url):req.url==='/_iam/r1/enroll/complete'?128*1024:32*1024;
   if(!Number.isSafeInteger(max)||max<1||max>2*1024*1024+32768)fail('IAM_BODY_POLICY_INVALID');
   if(req.headers['content-length']!==undefined){
    const len=req.headers['content-length'];
    if(typeof len!=='string'||!/^[0-9]+$/.test(len)||Number(len)>max)fail('BODY_TOO_LARGE',413);
   }
   const auth=req.headersDistinct?.authorization??[];
   if(auth.length>1)fail('AUTH_REQUIRED',401);
   let bearer;
   if(auth.length===1){
    const m=/^Bearer ([A-Za-z0-9_.-]{1,4096})$/.exec(auth[0]);
    if(!m)fail('AUTH_REQUIRED',401);
    bearer=m[1];
   }
   // Only server-configured transport metadata, never a body/header claim.
   const trustedPeer=await peerFromRequest(req);
   if(typeof trustedPeer!=='string'||trustedPeer.length<1||trustedPeer.length>256)fail('IAM_INGRESS_UNVERIFIED',503);
   const chunks=[];let n=0;
   for await(const chunk of req){
    n+=chunk.length;
    if(n>max)fail('BODY_TOO_LARGE',413);
    chunks.push(chunk);
   }
   let body;
   try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
   catch{fail('INVALID_JSON',422);}
   if(!body||typeof body!=='object'||Array.isArray(body))fail('INVALID_JSON_OBJECT',422);
   const result=await gateway.handle({method:req.method,path:req.url,body,bearer,trustedPeer});
   reply(200,result);
  }catch(e){
   // Never reflect raw exceptions, tokens, cert chains, SQL or stack traces.
   const known=Number.isSafeInteger(e?.status)&&e.status>=400&&e.status<=599&&errorCode.test(e.code??'');
   reply(known?e.status:503,{error:known?e.code:'IAM_UNAVAILABLE'});
  }
 };
}
