// D1-P PROBE-02: dormant, fixed target, read-only metadata diagnostic.
export const backupDiagnosticPath='/_staging/ops/backup-storage-diagnostic';
export function createBackupDiagnosticControl(env,{clock=Date.now,verifyCapability,inspect,runBounded,pins=null}) {
  const path='/_staging/ops/backup-storage-diagnostic';
  const binding=pins?.binding;
  const folder=pins?.folder;
  const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
  // Public source is deliberately unconfigured. Pins are trusted build/test inputs, never request inputs.
  if(!id(folder)||typeof binding!=='string'||binding.split('/').length!==9||!binding.split('/').every(id))return null;
  const digest=env.P22_BACKUP_DIAG_AUTH_SHA256;
  const until=Number(env.P22_BACKUP_DIAG_UNTIL_MS);
  const runId=env.P22_BACKUP_DIAG_RUN_ID;
  function profile() {
    return env.P22_BACKUP_DIAG==='enabled'&&env.P22_ENVIRONMENT==='staging'&&
      env.P22_SERVICE_MODE==='NORMAL'&&env.P22_STAGING_SYNTHETIC==='enabled'&&
      env.P22_STAGING_GOOGLE==='disabled'&&env.P22_MIGRATION_MODE==='off'&&
      !env.P22_E0_PROFILE&&env.P22_BACKUP!=='enabled'&&env.P22_DRIVE_BOOTSTRAP!=='enabled'&&
      !env.P22_DRIVE_ROTATION_PIN_CAP_SHA256&&!['private-only','private-uri'].includes(env.P22_DRIVE_PROBE_MODE)&&
      env.P22_NATIVE_PROBE_MODE!=='diagnostic-window'&&env.P22_BACKUP_DIAG_TARGET_BINDING===binding&&
      (!env.P22_BACKUP_PRIVATE_FOLDER_ID||env.P22_BACKUP_PRIVATE_FOLDER_ID===folder)&&
      id(env.P22_DRIVE_PROBE_FOLDER_ID)&&env.P22_DRIVE_PROBE_FOLDER_ID!==folder&&
      /^48133443133-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(env.P22_DRIVE_CLIENT_ID??'')&&
      env.P22_DRIVE_CLIENT_ID!==env.P22_GOOGLE_WEB_AUDIENCE&&
      typeof env.P22_DRIVE_CLIENT_SECRET==='string'&&env.P22_DRIVE_CLIENT_SECRET.length>0&&
      typeof env.P22_DRIVE_VAULT_KEY==='string'&&env.P22_DRIVE_VAULT_KEY.length>0&&
      typeof env.P22_STAGE26_DATABASE_URL==='string'&&env.P22_STAGE26_DATABASE_URL.length>0&&
      /^[a-f0-9]{64}$/.test(digest??'')&&id(runId)&&Number.isSafeInteger(until);
  }
  function open() {
    const now=clock();
    return profile()&&env.P22_BACKUP_DIAG_AUTH_SHA256===digest&&
      Number(env.P22_BACKUP_DIAG_UNTIL_MS)===until&&env.P22_BACKUP_DIAG_RUN_ID===runId&&
      until>now&&until<=now+20*60_000;
  }
  if(!open()||![verifyCapability,inspect,runBounded].every(x=>typeof x==='function'))return null;
  let outcome;
  const known=new Map([
    ['BACKUP_DIAG_WINDOW_CLOSED','WINDOW_CLOSED'],
    ['BACKUP_DIAG_TIMEOUT','TIMEOUT'],
    ['BACKUP_DIAG_DB_TARGET','DB_TARGET_UNVERIFIED'],
    ['BACKUP_DIAG_DB_UNAVAILABLE','DB_UNAVAILABLE'],
    ['DRIVE_VAULT_INTEGRITY','VAULT_INTEGRITY'],
    ['BACKUP_DIAG_VAULT_CONFIG','VAULT_CONFIG'],
    ['DRIVE_AUTH_REQUIRED','GRANT_UNAVAILABLE'],
    ['DRIVE_SCOPE_MISMATCH','GRANT_SCOPE_MISMATCH'],
    ['DRIVE_GATEWAY_CONFIG_REQUIRED','DRIVE_CONFIG'],
    ['DRIVE_FILE_NOT_FOUND','FOLDER_NOT_VISIBLE'],
    ['DRIVE_PRIVATE_SCOPE','FOLDER_NOT_PRIVATE_OWNER_ONLY'],
    ['DRIVE_FOLDER_REQUIRED','FOLDER_TYPE_MISMATCH'],
    ['DRIVE_NETWORK','DRIVE_NETWORK'],
    ['DRIVE_RETRY_REQUIRED','DRIVE_RETRY_REQUIRED'],
    ['DRIVE_METADATA_FAILED','DRIVE_METADATA_FAILED'],
    ['DRIVE_INVALID_RESPONSE','DRIVE_INVALID_RESPONSE']
  ]);
  const base={kind:'p22.backup-storage-diagnostic.v1',runId,environment:'staging',mode:'NORMAL',target:'configured-backups-folder',readOnly:true};
  return async function(req,reply){
    if(req.url!==path)return reply(404,{error:'NOT_FOUND'});
    if(!open())return reply(403,{error:'BACKUP_DIAG_WINDOW_CLOSED'});
    const header=req.headers?.authorization;
    const token=typeof header==='string'?header.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]:undefined;
    if(!token||!verifyCapability(token,digest))return reply(401,{error:'BACKUP_DIAG_AUTH_REQUIRED'});
    if(req.headers['transfer-encoding']!==undefined||
       (req.headers['content-length']!==undefined&&req.headers['content-length']!=='0'))return reply(422,{error:'BACKUP_DIAG_EMPTY_REQUEST_REQUIRED'});
    if(req.method==='GET')return outcome?reply(outcome.status==='RUNNING'?202:200,outcome):reply(404,{error:'BACKUP_DIAG_NOT_STARTED'});
    if(req.method!=='POST')return reply(405,{error:'METHOD_NOT_ALLOWED'});
    // Per-process bound only: replicas/restarts are not a distributed lock.
    // Operation is metadata-only, no Drive writes, no arbitrary target.
    if(outcome)return reply(409,{error:'BACKUP_DIAG_ALREADY_STARTED'});
    outcome={...base,status:'RUNNING'};
    const assertOpen=()=>{if(!open())throw Object.assign(Error('BACKUP_DIAG_WINDOW_CLOSED'),{code:'BACKUP_DIAG_WINDOW_CLOSED'});};
    try {
      await runBounded(async signal=>{
        assertOpen();
        await inspect({folder,assertOpen,signal});
        assertOpen();
      },Math.min(45000,until-clock()));
      outcome={...base,status:'PASS',databaseNameVerified:true,vaultGrantScopeVerified:true,folderIdVerified:true,ownerOnlyVerified:true,folderTypeVerified:true};
    } catch(e) {
      outcome={...base,status:'BLOCKED',code:known.get(e?.code)??'DIAGNOSTIC_UNAVAILABLE'};
    }
    return reply(200,outcome);
  };
}
