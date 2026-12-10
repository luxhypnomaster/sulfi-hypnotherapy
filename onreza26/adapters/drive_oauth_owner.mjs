import {OAuth2Client} from 'google-auth-library';
import {createDriveAccessToken,driveFileScope} from './drive_oauth.mjs';
import {fail} from '../core/security.mjs';


export function googleDriveOwner({clientId,clientSecret,redirectUri,folderId,technicalId,ownerEmail,request=fetch}) {
 const client = new OAuth2Client({clientId,clientSecret,redirectUri});
 async function get(accessToken,path) {
  const res = await request('https://www.googleapis.com/drive/v3/'+path,{
   headers:{Authorization:'Bearer '+accessToken},
   redirect:'manual',signal:AbortSignal.timeout(10000),
  });
  if (res.status !== 200) fail('DRIVE_PICKER_ACCESS_REQUIRED',403);
  return res.json();
 }
 return {
  authorize(state,challenge) {
   return client.generateAuthUrl({scope:[driveFileScope],state,access_type:'offline',
    prompt:'consent',include_granted_scopes:false,code_challenge:challenge,
    code_challenge_method:'S256'});
  },
  async exchange(code, verifier) {
   const {tokens} = await client.getToken({code,codeVerifier:verifier,redirect_uri:redirectUri});
   if (!tokens.refresh_token) fail('DRIVE_OFFLINE_GRANT_REQUIRED');
   const refreshToken = tokens.refresh_token;
   const accessToken = createDriveAccessToken({clientId,clientSecret,refreshToken});
   const access=await accessToken();
   const {user}=await get(access,'about?fields=user(permissionId,emailAddress)');
   if (typeof user?.permissionId!=='string' || !user.permissionId ||
       user.emailAddress?.toLowerCase()!==ownerEmail.toLowerCase()) fail('DRIVE_OWNER_MISMATCH',403);
   return {refreshToken,accessToken:access,ownerPermissionId:user.permissionId};
  },
  async verifyFolder(accessToken,ownerPermissionId) {
   const folder = await get(accessToken,'files/'+encodeURIComponent(folderId)+
    '?fields=id,name,mimeType,parents,trashed,shared,isAppAuthorized,permissions(id,type,role),capabilities(canAddChildren)');
   const permissions = folder.permissions;
   if (folder.id!==folderId || folder.name!=='temp' ||
       folder.mimeType!=='application/vnd.google-apps.folder' ||
       folder.shared!==false || folder.trashed!==false || folder.isAppAuthorized!==true ||
       folder.parents?.length!==1 || folder.parents[0]!==technicalId ||
       folder.capabilities?.canAddChildren!==true || permissions?.length!==1 ||
       permissions[0]?.id!==ownerPermissionId || permissions[0]?.type!=='user' ||
       permissions[0]?.role!=='owner') fail('DRIVE_FOLDER_SCOPE',403);
   return ownerPermissionId;
  },
 };
}
