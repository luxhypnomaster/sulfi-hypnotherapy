import {OAuth2Client} from 'google-auth-library';
import {enrollmentDenied as deny} from './enrollment_crypto.mjs';

// Real Google signature/audience verification. Expected nonce comes only from
// the stored server challenge. This is separate from the old Google exchange.
export function createEnrollmentGoogleVerifier({audience,client=new OAuth2Client()}) {
 if(typeof audience!=='string'||!/^[\w-]+\.apps\.googleusercontent\.com$/.test(audience))throw Error('GOOGLE_AUDIENCE_REQUIRED');
 return async ({idToken,expectedNonce,audience:requested})=>{
  if(requested!==audience||typeof expectedNonce!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(expectedNonce))deny();
  let payload;
  try {payload=(await client.verifyIdToken({idToken,audience})).getPayload();}
  catch {deny();}
  if(!payload||!['https://accounts.google.com','accounts.google.com'].includes(payload.iss)||
     payload.aud!==audience||payload.nonce!==expectedNonce||payload.email_verified!==true)deny();
  return {iss:'https://accounts.google.com',aud:payload.aud,sub:payload.sub,nonce:payload.nonce,
   emailVerified:payload.email_verified,exp:payload.exp,iat:payload.iat};
 };
}
