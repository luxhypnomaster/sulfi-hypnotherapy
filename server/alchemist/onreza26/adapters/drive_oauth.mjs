import {OAuth2Client} from 'google-auth-library';
import {fail} from '../core/security.mjs';

export const driveFileScope = 'https://www.googleapis.com/auth/drive.file';

export function createDriveAccessToken({clientId, clientSecret, refreshToken}, {
 createClient = options => new OAuth2Client(options),
} = {}) {
 if ([clientId,clientSecret,refreshToken].some(value => typeof value !== 'string' || !value.trim())) {
  fail('DRIVE_GATEWAY_CONFIG_REQUIRED');
 }
 const client = createClient({clientId,clientSecret});
 client.setCredentials({refresh_token:refreshToken});
 let verified, pending;
 async function refresh() {
  try {
   const {token} = await client.getAccessToken();
   if (!token) fail('DRIVE_AUTH_REQUIRED');
   if (token !== verified) {
    const {scopes} = await client.getTokenInfo(token);
    if (!Array.isArray(scopes) || scopes.length !== 1 || scopes[0] !== driveFileScope) {
     fail('DRIVE_SCOPE_MISMATCH');
    }
    verified = token;
   }
   return token;
  } catch (error) {
   verified = undefined;
   if (error?.code === 'DRIVE_SCOPE_MISMATCH') throw error;
   fail('DRIVE_AUTH_REQUIRED');
  }
 }
 return () => pending ??= refresh().finally(() => { pending = undefined; });
}
