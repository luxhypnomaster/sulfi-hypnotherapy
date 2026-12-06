// GAS7 MVP passive observer, no provider mutation or dispatch interface.
export function createPassiveObserver({targetRef,clock,readEvidence,store,authorizeRead,classify,maxAgeMs=300000,minIntervalMs=60000}){
  // readEvidence and authorizeRead are TRUSTED adapter outputs, never raw request fields.
  const states=new Set(["RUNNING","SLEEPING","RECOVERING","FAILED","UNKNOWN"]);
  const sources=new Set(["PROVIDER","KV","MAINTENANCE"]);
  const time=x=>Number.isSafeInteger(x)&&x>=0;
  if(typeof targetRef!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(targetRef)||
    ![clock,readEvidence,authorizeRead,classify,store?.read,store?.commit].every(f=>typeof f==="function")||
    !time(maxAgeMs)||maxAgeMs<60000||maxAgeMs>3600000||!time(minIntervalMs)||minIntervalMs<60000||minIntervalMs>maxAgeMs)throw Error("OBSERVER_CONFIG");
  function unknown(checkedAt=null){return {version:1,mode:"PASSIVE",targetRef,state:"UNKNOWN",source:null,observedAt:null,validUntil:null,checkedAt,reason:"EVIDENCE_UNAVAILABLE",serving:null,notice:null};}
  function fresh(e,now){return e&&e.targetRef===targetRef&&sources.has(e.source)&&time(e.observedAt)&&time(e.validUntil)&&e.observedAt<=now&&e.validUntil>now&&e.validUntil<=e.observedAt+maxAgeMs;}
  function project(e,now){
    if(!fresh(e,now)||e.verified!==true||!states.has(e.state))return unknown(now);
    let state=e.state,reason="VERIFIED_OBSERVATION",validUntil=e.validUntil;
    const serving=e.source==="PROVIDER"&&["ACTIVE_REVISION_CONFIRMED","ACTIVATION_UNCONFIRMED"].includes(e.serving)?e.serving:null;
    if(serving&&state==="UNKNOWN")reason="SERVING_STATE_ONLY";
    if(state==="FAILED"&&e.source!=="PROVIDER"){state="UNKNOWN";reason="FAILURE_UNCONFIRMED";}
    if(state==="RUNNING"){
      state="RUNNING_UNVERIFIED";reason="READINESS_UNVERIFIED";
      if(Array.isArray(e.probes)&&e.probes.length<=10&&e.probes.every(p=>p&&p.targetRef===targetRef&&time(p.observedAt)&&p.observedAt<=now&&time(p.validUntil)&&p.validUntil>now&&p.validUntil<=p.observedAt+maxAgeMs)){
        try {
          const d=classify(e.probes,{targetRef,now,notBefore:Math.max(0,now-maxAgeMs)});
          if(d.classification==="HEALTHY"){state="HEALTHY";reason="VERIFIED_READINESS";}
          else if(d.classification==="CONFIRMED_OTHER_ACTION"||d.classification==="CONFIRMED_REDEPLOY_SAFE"){state="FAILED";reason="VERIFIED_DIAGNOSTIC_FAILURE";}
          else if(d.scenarioCode==="EXPECTED_SLEEP"){state="SLEEPING";reason="EXPECTED_SLEEP";}
          else if(d.classification==="PLANNED_WORK"){state="UNKNOWN";reason="PLANNED_WORK";}
          if(state!=="RUNNING_UNVERIFIED"&&state!=="UNKNOWN"){
            if(!e.probes.length)return unknown(now);
            validUntil=Math.min(validUntil,...e.probes.map(p=>p.validUntil));
          }
        }catch(_){/* invalid probes cannot establish readiness */}
      }
    }
    return {...unknown(now),state,source:e.source,observedAt:e.observedAt,validUntil,reason,serving};
  }
  function view(r,now){
    if(!r||r.version!==1||r.targetRef!==targetRef||!time(r.checkedAt)||r.checkedAt>now)return unknown();
    const p=r.view;
    if(!fresh(p,now)||!["UNKNOWN","RUNNING_UNVERIFIED","HEALTHY","SLEEPING","RECOVERING","FAILED"].includes(p.state)||
      !["VERIFIED_OBSERVATION","FAILURE_UNCONFIRMED","READINESS_UNVERIFIED","VERIFIED_READINESS","VERIFIED_DIAGNOSTIC_FAILURE","EXPECTED_SLEEP","PLANNED_WORK","SERVING_STATE_ONLY"].includes(p.reason))return unknown(r.checkedAt);
    const n=r.notice,notice=p.state==="FAILED"&&n&&/^fault-[0-9]{1,16}$/.test(n.id)&&time(n.observedAt)&&n.observedAt<=now?{id:n.id,observedAt:n.observedAt,kind:"CONFIRMED_FAILURE"}:null;
    return {...unknown(r.checkedAt),state:p.state,source:p.source,observedAt:p.observedAt,validUntil:p.validUntil,reason:p.reason,serving:p.source==="PROVIDER"&&["ACTIVE_REVISION_CONFIRMED","ACTIVATION_UNCONFIRMED"].includes(p.serving)?p.serving:null,notice};
  }
  function tick(){
    const now=clock();if(!time(now))throw Error("OBSERVER_CLOCK");
    const prior=store.read();
    if(prior!==null&&(prior.version!==1||prior.targetRef!==targetRef||!time(prior.revision)||!time(prior.checkedAt)||prior.checkedAt>now||!time(prior.highwater)))throw Error("OBSERVER_STORE");
    if(prior&&now-prior.checkedAt<minIntervalMs)return view(prior,now);
    let e=null;try{e=readEvidence({targetRef,deadlineMs:now+10000,noWake:true});}catch(_){}
    const finished=clock();if(!time(finished)||finished<now)throw Error("OBSERVER_CLOCK");
    let p=finished>now+10000?unknown(finished):project(e,finished);
    if(time(p.observedAt)&&p.observedAt<(prior?.highwater??0))p=unknown(finished);
    const notice=p.state==="FAILED"?(prior?.notice??{id:"fault-"+finished,observedAt:p.observedAt}):p.state==="UNKNOWN"?prior?.notice??null:null;
    const next={version:1,targetRef,revision:(prior?.revision??0)+1,checkedAt:finished,highwater:Math.max(prior?.highwater??0,p.observedAt??0),view:p,notice};
    if(store.commit(prior?.revision??0,next)!==true)throw Error("OBSERVER_COMMIT_UNKNOWN");
    return view(next,finished);
  }
  function read(actor){
    const now=clock();if(!time(now)||authorizeRead(actor,{targetRef,mode:"PASSIVE",now})!==true)throw Error("OBSERVER_ACCESS_DENIED");
    const r=store.read(),end=clock();
    if(!time(end)||end<now||authorizeRead(actor,{targetRef,mode:"PASSIVE",now:end})!==true)throw Error("OBSERVER_ACCESS_DENIED");
    return view(r,end);
  }
  return {tick,read};
}
