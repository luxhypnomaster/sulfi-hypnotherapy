import {OAuth2Client} from 'google-auth-library';
import {fail} from '../core/security.mjs';

export const googleIssuer = 'https://accounts.google.com';
export const googleSubject = /^[A-Za-z0-9_-]{1,200}$/;

export function createGoogleIdentityVerifier({
 audience, clock = () => Math.floor(Date.now() / 1000), client = new OAuth2Client(),includeVerifiedEmail=false,
}) {
 if (typeof audience !== 'string' || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(audience)) {
  fail('GOOGLE_AUDIENCE_REQUIRED');
 }
 return async function verifyGoogleIdentity(token) {
  if (typeof token !== 'string' || token.length > 16384 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
   fail('AUTH_REQUIRED',401);
  }
  let identity;
  try {
   const ticket = await client.verifyIdToken({idToken: token, audience});
   identity = ticket.getPayload();
  } catch {
   fail('AUTH_REQUIRED',401);
  }
  const now = clock();
  if (!identity || ![googleIssuer,'accounts.google.com'].includes(identity.iss) ||
      identity.aud !== audience || typeof identity.sub !== 'string' ||
      !googleSubject.test(identity.sub) || identity.email_verified !== true ||
      !Number.isSafeInteger(identity.exp) || !Number.isSafeInteger(identity.iat) ||
      identity.exp <= now || identity.iat > now + 60 || identity.exp <= identity.iat ||
      identity.exp - identity.iat > 3700 ||
      (identity.nbf !== undefined && (!Number.isSafeInteger(identity.nbf) || identity.nbf > now))) {
   fail('AUTH_REQUIRED',401);
  }
  return {kind: 'google-identity', iss: googleIssuer, aud: audience, sub: identity.sub, exp: identity.exp,
   ...(includeVerifiedEmail ? {email:identity.email} : {})};
 };
}

export function parseOwnerSubjects(value) {
 let principals;
 try { principals = JSON.parse(value); } catch { fail('OWNER_PRINCIPALS_REQUIRED'); }
 if (!Array.isArray(principals) || principals.length < 1 || principals.length > 20 ||
     new Set(principals).size !== principals.length ||
     principals.some(sub => typeof sub !== 'string' || !googleSubject.test(sub))) {
  fail('OWNER_PRINCIPALS_REQUIRED');
 }
 return new Set(principals);
}
