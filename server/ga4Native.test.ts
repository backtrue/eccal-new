import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { createGa4ReadService, projectGa4Response, validateGa4Report } from "./ga4ReadService";
import { createGa4Google, createGa4Transport, type Ga4Transport } from "./ga4Google";
import { createGa4Router } from "./ga4Routes";
import { createGa4Repository, type Ga4Connection, type Ga4Credential, type Ga4Repository } from "./ga4Repository";
import { GA4_OPERATIONS, GA4_SCOPE, Ga4Error } from "./ga4Contracts";
import { createGa4ConnectionUrl, validateGa4ConnectionTicket } from "./ga4ConnectionTicket";
import { selectGa4SourceProvider } from "./ga4Runtime";

const userId = "synthetic-member-a", connectionId = "00000000-0000-4000-8000-000000000001";
const credential: Ga4Credential = { accessToken: "synthetic-private-access", refreshToken: "synthetic-private-refresh",
  expiresAt: Date.now() + 3600_000, clientId: "synthetic-client", subject: "synthetic-google-a", scopes: [GA4_SCOPE] };
const deadline = () => { const startedAtMs = Date.now(); return {startedAtMs,deadlineAtMs:startedAtMs+45000}; };
const query = () => ({userId,connectionId,generation:1,deadline:deadline(),propertyId:"123"});
const table = () => ({metricHeaders:[{name:"activeUsers",type:"TYPE_INTEGER"}],
  rows:[{metricValues:[{value:"9007199254740993"}]}],rowCount:51,
  metadata:{timeZone:"Asia/Taipei",currencyCode:"TWD",subjectToThresholding:true,
    samplingMetadatas:[{samplesReadCount:"50",samplingSpaceSize:"100"}]},
  propertyQuota:{tokensPerDay:{consumed:1,remaining:10}}});
function harness() {
  const c: Ga4Connection = {userId,connectionId,generation:1,status:"active",provider:"google_analytics",envelope:"synthetic"};
  let imports = 0, refreshes = 0, sourceReads = 0, requests: string[] = [];
  let stored = {...credential};
  let onRequest: ((url:string, report?:Record<string, unknown>) => any) | undefined;
  const repo: Ga4Repository = {
    decrypt: () => ({...stored}),
    eligible: async i => c.status === "active" && c.userId === i.userId && c.connectionId === i.connectionId && c.generation === i.generation,
    locked: async (id, op) => {
      if(id !== c.userId) throw new Ga4Error("GA4_CONNECTION_REJECTED",404);
      return op({connection:c,
        activate:async(provider, token)=>{c.status="active";c.provider=provider;c.generation++;return {...c};},
        save:async next=>{stored={...next};},invalidate:async(status)=>{c.status=status;c.generation++;}});
    },
  };
  const google = {
    info:async()=>({subject:credential.subject,scopes:[GA4_SCOPE]}),
    importToken:async()=>{imports++;return {...credential};},
    refresh:async()=>{refreshes++;return {...credential,accessToken:"synthetic-refreshed-access"};},
    request:async(url:string,_c:any,_q:any,report?:Record<string,unknown>)=>{
      requests.push(url); if(onRequest)return onRequest(url,report);
      if(url.includes("accountSummaries"))return {accountSummaries:[{name:"accountSummaries/5",account:"accounts/5",
        propertySummaries:[{property:"properties/123"}]}],nextPageToken:"page-two"};
      if(url.endsWith("metadata"))return {name:"properties/123/metadata",conversions:[{conversionAction:"conversionActions/7",displayName:"purchase"}]};
      if(url.includes("reportingDataAnnotations"))return {reportingDataAnnotations:[{name:"properties/123/reportingDataAnnotations/8",title:"Synthetic note"}],nextPageToken:"more"};
      if(url.includes("googleAdsLinks"))return {googleAdsLinks:[{name:"properties/123/googleAdsLinks/8"}]};
      if(url.endsWith(":runFunnelReport"))return {funnelTable:table(),funnelVisualization:table()};
      if(url.includes(":run"))return {...table(),
        metricHeaders:(report?.metrics as any[]).map(m=>({name:m.name,type:"TYPE_INTEGER"})),
        ...(url.includes("v1alpha")?{metadata:{...table().metadata,section:"SECTION_ADVERTISING"}}:{})};
      return {name:"properties/123",timeZone:"Asia/Taipei",currencyCode:"TWD"};
    },
  };
  const service=createGa4ReadService({repository:repo,google,readSource:async()=>{
    sourceReads++;return {provider:"google_analytics",expectedSubject:credential.subject,
      token:{...credential,expiresAt:new Date(credential.expiresAt)}};
  }});
  return {c,repo,google,service,requests,get imports(){return imports;},get refreshes(){return refreshes;},
    get sourceReads(){return sourceReads;},setRequest(fn:typeof onRequest){onRequest=fn;}};
}

test("all nine analytical operations use exact documented versions and preserve semantics", async () => {
  const h=harness();
  const reports: Record<string,any> = {
    "run-report":{metrics:[{name:"activeUsers"}],offset:"50",limit:"50"},
    "run-realtime-report":{metrics:[{name:"activeUsers"}],minuteRanges:[{startMinutesAgo:29,endMinutesAgo:0}]},
    "run-funnel-report":{funnel:{steps:[{name:"entry",filterExpression:{funnelFieldFilter:{fieldName:"eventName",
      stringFilter:{matchType:"EXACT",value:"session_start"}}}}]}},
    "run-conversions-report":{metrics:[{name:"allConversionsByInteractionDate"}],
      conversionSpec:{conversionActions:["conversionActions/7"],attributionModel:"DATA_DRIVEN"}},
  };
  for(const op of GA4_OPERATIONS) {
    const base=query();const {propertyId: _property, ...withoutProperty}=base;
    const result:any=await h.service.read(op,{...(op==="list-properties"?withoutProperty:base),...(reports[op]?{report:reports[op]}:{})});
    assert.equal(result.operation,op);assert.equal(result.generation,1);
    if(op==="run-report"){
      assert.equal(result.data.rows[0].metricValues[0].value,"9007199254740993");
      assert.equal(result.data.metadata.currencyCode,"TWD");assert.equal(result.data.rowCount,51);
      assert.deepEqual(result.data.propertyQuota,table().propertyQuota);
      assert.equal(result.pagination.offset,"50");assert.equal(result.pagination.automatic,false);
    }
    if(op==="list-properties")assert.equal(result.pagination.nextPageToken,"page-two");
    if(op==="get-metadata")assert.equal(result.data.conversions[0].conversionAction,"conversionActions/7");
  }
  for(const path of ["v1alpha/properties/123/metadata","v1alpha/properties/123:runReport",
    "v1alpha/properties/123:runFunnelReport","v1beta/properties/123:runRealtimeReport",
    "v1alpha/properties/123/reportingDataAnnotations","v1beta/accountSummaries"]){
    assert.ok(h.requests.some(u=>u.endsWith(path)),path);
  }
});
test("collection continuation tokens and annotation filters reach the identical official collection",async()=>{
  for(const op of ["list-properties","list-google-ads-links","list-annotations"] as const){
    const h=harness(),pageToken="synthetic-next+/==",filter='title:"Synthetic note"';
    h.setRequest(url=>{
      const target=new URL(url);
      if(target.pathname==="/v1beta/properties/123")return {name:"properties/123",timeZone:"Asia/Taipei"};
      assert.equal(target.searchParams.get("pageToken"),pageToken);
      assert.equal(target.searchParams.get("pageSize"),"2");
      if(op==="list-annotations")assert.equal(target.searchParams.get("filter"),filter);
      const collection=op==="list-properties"?"accountSummaries":op==="list-annotations"?"reportingDataAnnotations":"googleAdsLinks";
      return {[collection]:[],nextPageToken:"synthetic-last-page"};
    });
    const {propertyId:_property,...base}=query();
    const result:any=await h.service.read(op,{...base,...(op==="list-properties"?{}:{propertyId:"123"}),
      pageSize:2,pageToken,...(op==="list-annotations"?{filter}:{})});
    assert.equal(result.pagination.nextPageToken,"synthetic-last-page");
    assert.equal(result.pagination.automatic,false);
  }
});
test("all three management collections return two ordered pages without gaps or duplicates",async()=>{
  for(const op of ["list-properties","list-google-ads-links","list-annotations"] as const){
    const h=harness(),collection=op==="list-properties"?"accountSummaries":
      op==="list-annotations"?"reportingDataAnnotations":"googleAdsLinks";
    const filter='title:"Synthetic note"',token="synthetic-page-two+/==";
    const item=(id:number)=>collection==="accountSummaries"?
      {name:`accountSummaries/${id}`,account:`accounts/${id}`,propertySummaries:[{property:`properties/${100+id}`}]}:
      {name:`properties/123/${collection}/${id}`};
    let pages=0;
    h.setRequest(url=>{
      const target=new URL(url);
      if(target.pathname==="/v1beta/properties/123")return {name:"properties/123",timeZone:"Asia/Taipei"};
      assert.equal(target.searchParams.get("pageSize"),"1");
      assert.equal(target.searchParams.get("filter"),op==="list-annotations"?filter:null);
      assert.equal(target.searchParams.get("pageToken"),pages===0?null:token);
      assert.ok(pages<2);
      return pages++===0?{[collection]:[item(8)],nextPageToken:token}:{[collection]:[item(9)]};
    });
    const {propertyId:_property,...base}=query();
    const q={...base,...(op==="list-properties"?{}:{propertyId:"123"}),pageSize:1,
      ...(op==="list-annotations"?{filter}:{})};
    const first:any=await h.service.read(op,q);
    assert.equal(first.pagination.nextPageToken,token);
    const second:any=await h.service.read(op,{...q,pageToken:first.pagination.nextPageToken});
    assert.equal(second.pagination.nextPageToken,null);
    const names=[...first.data[collection],...second.data[collection]].map(row=>row.name);
    assert.deepEqual(names,[item(8).name,item(9).name]);
    assert.equal(new Set(names).size,2);assert.equal(pages,2);
  }
});

test("active native bindings validate their envelope before returning connection success",async()=>{
  const h=harness();let decrypts=0;
  h.repo.decrypt=()=>{decrypts++;throw new Ga4Error("GA4_CREDENTIAL_INVALID",409);};
  const status=await h.service.status(userId,deadline());
  assert.equal(status.status,"reauthorization_required");assert.equal(status.generation,2);
  assert.equal(h.c.provider,"google_analytics");assert.equal(decrypts,1);assert.equal(h.imports,0);
  assert.equal(h.sourceReads,0);
  assert.equal((await h.service.status(userId,deadline())).status,"reauthorization_required");
  assert.equal(decrypts,1);assert.equal(h.imports,0);
  assert.equal(h.sourceReads,0);
});

test("native status and begin expose reauthorization for an active corrupt envelope",async()=>{
  const h=harness(),app=express(),caller="synthetic-native-status-service-token-at-least-32-bytes";
  h.repo.decrypt=()=>{throw new Ga4Error("GA4_CREDENTIAL_INVALID",409);};
  app.use("/api/ga4/internal",createGa4Router({getCallerToken:()=>caller,
    getUser:async id=>({id}),getMembership:async id=>({user_id:id}),load:async()=>h.service,
    issueConnectionUrl:id=>createGa4ConnectionUrl(id,"synthetic-native-status-key-at-least-32-bytes")}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address() as {port:number};
  try{
    for(const op of ["connection-status","begin-connection"]){
      const response=await fetch(`http://127.0.0.1:${address.port}/api/ga4/internal/${op}`,{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${caller}`},
        body:JSON.stringify({userId,deadline:deadline()})});
      assert.equal(response.status,200);
      const body:any=await response.json();assert.equal(body.status,"reauthorization_required");
      assert.equal(body.generation,2);assert.equal(body.connectionId,connectionId);
      if(op==="begin-connection")assert.equal(new URL(body.connectionUrl).pathname,"/api/auth/google-analytics");
    }
    assert.equal(h.imports,0);assert.equal(h.requests.length,0);
    assert.equal(h.sourceReads,0);
  }finally{server.close();await once(server,"close");}
});

test("old valid authorization is adopted once, with no forced OAuth or main-account fallback",async()=>{
  const h=harness();h.c.status="disconnected";
  assert.equal((await h.service.status(userId,deadline())).status,"active");
  await h.service.status(userId,deadline());assert.equal(h.imports,1);
  h.google.request=async()=>{throw new Ga4Error("GA4_RESOURCE_NOT_ELIGIBLE",403);};
  await assert.rejects(h.service.read("get-property-details",{...query(),generation:h.c.generation}),/GA4_RESOURCE_NOT_ELIGIBLE/);
  assert.equal(h.imports,1);
});
test("disconnecting a selected dedicated account cannot silently import main Google credentials",()=>{
  assert.equal(selectGa4SourceProvider(false,"google_analytics"),null);
  assert.equal(selectGa4SourceProvider(true,"google_analytics"),"google_analytics");
  assert.equal(selectGa4SourceProvider(true,"google"),"google");
  assert.equal(selectGa4SourceProvider(true,null),"google_analytics");
  assert.equal(selectGa4SourceProvider(false,null),"google");
});
test("OAuth handoff is opaque, member-bound, tamper-resistant and expires without granting login",()=>{
  const key="synthetic-handoff-key-at-least-32-bytes",now=Date.now();
  const url=new URL(createGa4ConnectionUrl(userId,key,now)),ticket=url.searchParams.get("ga4_ticket");
  assert.ok(!url.toString().includes(userId));assert.equal(url.pathname,"/api/auth/google-analytics");
  assert.equal(validateGa4ConnectionTicket(ticket,userId,key,now),true);
  assert.equal(validateGa4ConnectionTicket(ticket,"foreign",key,now),false);
  assert.equal(validateGa4ConnectionTicket(ticket,userId,key,now+300001),false);
  assert.equal(validateGa4ConnectionTicket(`${ticket}tampered`,userId,key,now),false);
  assert.equal(validateGa4ConnectionTicket(ticket,userId,`${key}other`,now),false);
});

test("foreign member and connection cannot query a pinned credential",async()=>{
  const h=harness();
  await assert.rejects(h.service.read("get-property-details",{...query(),userId:"synthetic-member-b"}),/GA4_CONNECTION_REJECTED/);
  await assert.rejects(h.service.read("get-property-details",{...query(),connectionId:"foreign"}),/GA4_CONNECTION_REJECTED/);
  assert.equal(h.requests.length,0);
});

for(const mode of ["success","transport-error","malformed","google-rejected"]){
  test(`stale generation wins after ${mode}`,async()=>{
    const h=harness();
    h.setRequest(()=>{h.c.generation++;
      if(mode==="transport-error")throw Error("synthetic-private-access");
      if(mode==="google-rejected")throw new Ga4Error("GA4_RESOURCE_NOT_ELIGIBLE",403);
      return mode==="malformed"?{bad:true}:{name:"properties/123"};});
    await assert.rejects(h.service.read("get-property-details",query()),/GA4_CONNECTION_REJECTED/);
  });
}
test("alpha ineligibility never triggers event-report fallback",async()=>{
  const h=harness();h.setRequest(url=>url.includes(":runReport")?table():{name:"properties/123"});
  await assert.rejects(h.service.read("run-conversions-report",{...query(),report:{
    metrics:[{name:"eventCount"}],conversionSpec:{}}}),/GA4_CONVERSIONS_NOT_AVAILABLE/);
  assert.equal(h.requests.filter(u=>u.includes(":runReport")).length,1);
  const rejected=harness();
  rejected.setRequest(url=>{
    if(url.includes(":runReport"))throw new Ga4Error("GA4_RESOURCE_NOT_ELIGIBLE",403);
    return {name:"properties/123"};
  });
  await assert.rejects(rejected.service.read("run-conversions-report",{...query(),report:{
    metrics:[{name:"allConversionsByInteractionDate"}],conversionSpec:{}}}),/GA4_RESOURCE_NOT_ELIGIBLE/);
  assert.equal(rejected.requests.filter(u=>u.includes(":runReport")).length,1);
  assert.ok(!rejected.requests.some(u=>u.includes("v1beta/properties/123:runReport")));
  assert.equal(rejected.c.status,"active"); // Grant remains valid; this resource's alpha capability was rejected.
});
test("empty Google advertising reports preserve omitted fields and reject unlabelled values",async()=>{
  const metadata={section:"SECTION_ADVERTISING",timeZone:"Asia/Taipei",currencyCode:"USD"};
  const empty={metadata,propertyQuota:{tokensPerDay:{consumed:1,remaining:9999}},kind:"analyticsData#runReport"};
  const report={dateRanges:[{startDate:"7daysAgo",endDate:"yesterday"}],
    metrics:[{name:"allConversionsByConversionDate"}],conversionSpec:{conversionActions:[],attributionModel:"DATA_DRIVEN"}};
  for(const raw of [empty,{...empty,metricHeaders:[],rows:[],rowCount:0}]){
    const h=harness();h.setRequest(url=>url.endsWith(":runReport")?raw:{name:"properties/123"});
    const result=await h.service.read("run-conversions-report",{...query(),report});
    assert.deepEqual(result.data,raw);
    assert.equal(Object.hasOwn(result.data,"rowCount"),Object.hasOwn(raw,"rowCount"));
    assert.equal(Object.hasOwn(result.data,"metricHeaders"),Object.hasOwn(raw,"metricHeaders"));
    assert.equal(h.requests.filter(url=>url.endsWith(":runReport")).length,1);
  }
  for(const raw of [{...empty,rowCount:1},{...empty,rows:[{metricValues:[{value:"1"}]}]},
    {...empty,metricHeaders:null},{...empty,metadata:{section:"SECTION_REPORTING"}}]){
    const h=harness();h.setRequest(url=>url.endsWith(":runReport")?raw:{name:"properties/123"});
    await assert.rejects(h.service.read("run-conversions-report",{...query(),report}),/GA4_INVALID_RESPONSE/);
  }
  assert.throws(()=>projectGa4Response("run-report",empty,"properties/123",credential),/GA4_INVALID_RESPONSE/);
});

test("conversion metrics alone use alpha reporting and still require the advertising section",async()=>{
  const h=harness();
  const report={metrics:[{name:"allConversionsByInteractionDate"}]};
  const result:any=await h.service.read("run-conversions-report",{...query(),report});
  assert.equal(result.data.metadata.section,"SECTION_ADVERTISING");
  assert.equal(result.data.metricHeaders[0].name,"allConversionsByInteractionDate");
  assert.ok(h.requests.some(u=>u.endsWith("v1alpha/properties/123:runReport")));
  const ordinary=harness();
  ordinary.setRequest(url=>url.includes(":runReport")?table():{name:"properties/123"});
  await assert.rejects(ordinary.service.read("run-conversions-report",{...query(),report:{
    metrics:[{name:"eventCount"}]}}),/GA4_CONVERSIONS_NOT_AVAILABLE/);
  assert.equal(ordinary.requests.filter(u=>u.includes(":runReport")).length,1);
});
test("realtime and funnel reject historical/report-incompatible fields",()=>{
  assert.throws(()=>validateGa4Report("run-realtime-report",{metrics:[{name:"activeUsers"}],dateRanges:[]}),/GA4_INVALID_QUERY/);
  assert.throws(()=>validateGa4Report("run-realtime-report",{metrics:[{name:"activeUsers"}],offset:"1"}),/GA4_INVALID_QUERY/);
  assert.throws(()=>validateGa4Report("run-funnel-report",{metrics:[{name:"activeUsers"}]}),/GA4_INVALID_QUERY/);
  assert.throws(()=>validateGa4Report("run-conversions-report",{metrics:[{name:"eventCount"}],conversionSpec:"invalid"}),/GA4_INVALID_QUERY/);
});
test("missing data stays missing; response types, threshold and sampling are retained",()=>{
  const noRows={metricHeaders:[{name:"activeUsers",type:"TYPE_INTEGER"}]};
  assert.deepEqual(projectGa4Response("run-report",noRows,"properties/123",credential),noRows);
  const result=projectGa4Response("run-report",table(),"properties/123",credential);
  assert.deepEqual(result.metadata,table().metadata);assert.deepEqual(result.metricHeaders,table().metricHeaders);
});
test("secret fields, echoed credentials and contradictory resource names are rejected",()=>{
  for(const raw of [{name:"properties/124"},{name:"properties/123",access_token:"synthetic"},
    {name:"properties/123",displayName:credential.refreshToken}]){
    assert.throws(()=>projectGa4Response("get-property-details",raw,"properties/123",credential),/GA4_INVALID_RESPONSE/);
  }
  assert.throws(()=>projectGa4Response("list-annotations",{
    reportingDataAnnotations:[{name:"properties/1234/reportingDataAnnotations/1"}]},"properties/123",credential),/GA4_INVALID_RESPONSE/);
});
test("token refresh verifies client, actual scope and pinned Google subject",async()=>{
  let stage=0;
  const transport:Ga4Transport=async(url)=>url.endsWith("/token")?
    {access_token:"synthetic-new-access",expires_in:3600}:
    {aud:"synthetic-client",sub:stage===0?"foreign-subject":credential.subject,scope:stage===2?"email":GA4_SCOPE};
  const google=createGa4Google(transport,"synthetic-client","synthetic-secret");
  await assert.rejects(google.refresh(credential,Date.now()+45000),/GA4_GOOGLE_ACCOUNT_MISMATCH/);
  stage=1;assert.equal((await google.refresh(credential,Date.now()+45000)).refreshToken,credential.refreshToken);
  stage=2;await assert.rejects(google.refresh(credential,Date.now()+45000),/GA4_SCOPE_REQUIRED/);
  const editOnly=createGa4Google(async()=>({aud:credential.clientId,sub:credential.subject,
    scope:"https://www.googleapis.com/auth/analytics.edit"}),credential.clientId,"synthetic-secret");
  await assert.rejects(editOnly.info(credential.accessToken,Date.now()+45000),/GA4_SCOPE_REQUIRED/);
  const legacyRead=createGa4Google(async()=>({aud:credential.clientId,sub:credential.subject,
    scope:"https://www.googleapis.com/auth/analytics"}),credential.clientId,"synthetic-secret");
  assert.equal((await legacyRead.info(credential.accessToken,Date.now()+45000)).subject,credential.subject);
});
test("a valid old grant with no stored expiry or refresh token is not forced through consent",async()=>{
  let calls=0;
  const google=createGa4Google(async()=>{
    calls++;return {aud:credential.clientId,sub:credential.subject,scope:GA4_SCOPE,expires_in:"3500"};
  },credential.clientId,"synthetic-secret");
  const imported=await google.importToken({accessToken:credential.accessToken},Date.now()+45000);
  assert.equal(imported.subject,credential.subject);assert.equal(calls,1);
  assert.ok(imported.expiresAt>Date.now()+3400_000);
});
test("stale access-token expiry is recovered with the same persisted refresh grant",async()=>{
  let exchanges=0;
  const google=createGa4Google(async(url,init)=>{
    if(url.endsWith("/token")){exchanges++;return {access_token:"synthetic-refreshed-access",expires_in:3600};}
    if(new Headers(init.headers).get("authorization")?.includes(credential.accessToken))
      throw new Ga4Error("GA4_REAUTHORIZATION_REQUIRED",401);
    return {aud:credential.clientId,sub:credential.subject,scope:GA4_SCOPE,expires_in:"3500"};
  },credential.clientId,"synthetic-secret");
  const imported=await google.importToken({...credential,expiresAt:new Date(Date.now()+3600_000)},Date.now()+45000);
  assert.equal(imported.subject,credential.subject);assert.equal(exchanges,1);
});
test("an access rejection recovers once on the pinned account and never retries resource errors",async()=>{
  const h=harness();let calls=0;
  h.setRequest(()=>{
    calls++;if(calls===1)throw new Ga4Error("GA4_REAUTHORIZATION_REQUIRED",401);
    return {name:"properties/123",timeZone:"Asia/Taipei"};
  });
  const result:any=await h.service.read("get-property-details",query());
  assert.equal(result.data.name,"properties/123");assert.equal(h.refreshes,1);assert.equal(calls,2);
  h.setRequest(()=>{calls++;throw new Ga4Error("GA4_RESOURCE_NOT_ELIGIBLE",403);});
  await assert.rejects(h.service.read("get-property-details",query()),/GA4_RESOURCE_NOT_ELIGIBLE/);
  assert.equal(h.refreshes,1);assert.equal(calls,3);
});
test("a response cannot substitute a different metric and claim report success",async()=>{
  const h=harness();h.setRequest(url=>url.includes(":runReport")?table():{name:"properties/123"});
  await assert.rejects(h.service.read("run-report",{...query(),report:{metrics:[{name:"eventCount"}]}}),/GA4_INVALID_RESPONSE/);
});
test("transport errors cannot expose credential-bearing Google error text",async()=>{
  const transport=createGa4Transport(async()=>new Response(JSON.stringify({
    error:{message:credential.accessToken}}),{status:403}) as any);
  await assert.rejects(transport("https://analyticsdata.googleapis.com/v1alpha/properties/123:runReport",{},Date.now()+10000),
    (e:any)=>e.code==="GA4_RESOURCE_NOT_ELIGIBLE"&&!String(e).includes(credential.accessToken));
});
test("credential AAD rejects member and generation substitution after a real encryption roundtrip",async()=>{
  const row:any={userId,connectionId,generation:0,status:"disconnected",provider:null,envelope:null};
  const sql:string[]=[];
  const repo=createGa4Repository({connect:async()=>({
    release:()=>{},query:async(text,params)=>{
      sql.push(text);
      if(text.includes("SELECT user_id"))return {rows:[row]};
      if(text.includes("SET generation=$2")){
        Object.assign(row,{generation:params![1],status:"active",provider:params![2],envelope:params![3]});
      }
      return {rows:[]};
    },
  })},"synthetic-key-at-least-thirty-two-bytes","synthetic-client");
  const activated=await repo.locked(userId,s=>s.activate("google_analytics",credential));
  assert.deepEqual(repo.decrypt(activated),credential);
  for(const altered of [{...activated,userId:"foreign"},{...activated,generation:2},
    {...activated,connectionId:"00000000-0000-4000-8000-000000000002"}]){
    assert.throws(()=>repo.decrypt(altered),/GA4_CREDENTIAL_INVALID/);
  }
  assert.ok(sql.some(s=>s.includes("pg_advisory_xact_lock")));
  assert.ok(sql.some(s=>s.includes("FOR UPDATE")));
  assert.ok(sql.includes("COMMIT"));
});
test("all eleven HTTP routes require service identity and member validation",async()=>{
  const h=harness(),app=express(),caller="synthetic-service-token-at-least-32-bytes";
  app.use("/api/ga4/internal",createGa4Router({getCallerToken:()=>caller,
    getUser:async id=>id===userId?{id}:null,getMembership:async id=>({user_id:id}),load:async()=>h.service}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address() as {port:number};
  const request=(op:string,body:any,token=caller)=>fetch(`http://127.0.0.1:${address.port}/api/ga4/internal/${op}`,
    {method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify(body)});
  try {
    assert.equal((await request("connection-status",{userId,deadline:deadline()},"bad")).status,401);
    assert.equal((await request("connection-status",{userId:"foreign",deadline:deadline()})).status,404);
    for(const op of ["begin-connection","connection-status"]){
      const res=await request(op,{userId,deadline:deadline()});assert.equal(res.status,200);
      const body=await res.json() as any;assert.equal(body.connectionId,connectionId);
      assert.ok(!JSON.stringify(body).includes(credential.accessToken));
    }
    for(const op of GA4_OPERATIONS){
      const report=op==="run-funnel-report"?{funnel:{steps:[{name:"synthetic"}]}}
        : {metrics:[{name:op==="run-conversions-report"?"allConversionsByInteractionDate":"activeUsers"}],
          ...(op==="run-conversions-report"?{conversionSpec:{}}:{})};
      const base=query();const {propertyId:_property,...withoutProperty}=base;
      const res=await request(op,{...(op==="list-properties"?withoutProperty:base),...(op.startsWith("run-")?{report}:{})});
      assert.equal(res.status,200,op);
      const body=await res.json() as any;assert.equal(body.operation,op);
      assert.ok(!JSON.stringify(body).includes(credential.accessToken));
    }
  }finally{server.close();await once(server,"close");}
});
