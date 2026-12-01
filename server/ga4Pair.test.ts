/**
 * Explicit two-checkout integration test, with synthetic identities/Google data.
 * Skips only when the companion development checkout has not been prepared.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { once } from "node:events";
import express from "express";
import { createGa4Router } from "./ga4Routes";
import { createGa4ReadService } from "./ga4ReadService";
import { Ga4Error } from "./ga4Contracts";
import type { Ga4Connection, Ga4Repository, Ga4Credential } from "./ga4Repository";
import { createGa4ConnectionUrl } from "./ga4ConnectionTicket";

const companion = "../.local/checkouts/thinkwithblack-mcp/src/ga4/";
test("MCP's eleven real handlers interoperate with ECCAL's HTTP router and reject stale/cross-member reads",
  {skip:!existsSync(".local/checkouts/thinkwithblack-mcp/src/ga4/client.ts")},async()=>{
    const {Ga4Client}=await import(`${companion}client.ts`);
    const {registerGa4Tools}=await import(`${companion}tools.ts`);
    const member="synthetic-pair-a",token="synthetic-pair-service-at-least-thirty-two-bytes";
    const c:Ga4Connection={userId:member,connectionId:"00000000-0000-4000-8000-000000000003",generation:1,
      status:"active",provider:"google_analytics",envelope:"synthetic"};
    const credential:Ga4Credential={accessToken:"synthetic-google-private",refreshToken:"synthetic-refresh-private",
      expiresAt:Date.now()+3600_000,clientId:"synthetic-client",subject:"synthetic-subject",scopes:[]};
    let stale=false,memberCalls=0,oldGrant=false;
    const repo:Ga4Repository={
      decrypt:()=>credential,eligible:async q=>q.userId===c.userId&&q.connectionId===c.connectionId&&q.generation===c.generation,
      locked:async (userId,op)=>{
        if(userId!==member)throw new Ga4Error("GA4_CONNECTION_REJECTED",404);
        return op({connection:c,save:async()=>{},activate:async()=>{c.status="active";c.generation++;return c;},
          invalidate:async()=>{c.generation++;}});
      },
    };
    const service=createGa4ReadService({repository:repo,readSource:async()=>oldGrant?{
      provider:"google_analytics",expectedSubject:credential.subject,token:{...credential,expiresAt:new Date(credential.expiresAt)},
    }:null,google:{
      info:async()=>({subject:credential.subject,scopes:[]}),importToken:async()=>credential,refresh:async()=>credential,
      request:async(url)=>{
        if(stale)c.generation++;
        if(url.endsWith("accountSummaries"))return {accountSummaries:[],nextPageToken:"synthetic-next"};
        if(url.endsWith("metadata"))return {name:"properties/123/metadata",conversions:[]};
        if(url.endsWith("googleAdsLinks"))return {googleAdsLinks:[]};
        if(url.endsWith("reportingDataAnnotations"))return {reportingDataAnnotations:[]};
        if(url.includes("runFunnelReport"))return {funnelTable:{},funnelVisualization:{}};
        if(url.includes(":run"))return {metricHeaders:[{name:"activeUsers",type:"TYPE_INTEGER"}],
          rows:[{metricValues:[{value:"1"}]}],metadata:{section:"SECTION_ADVERTISING",currencyCode:"TWD",timeZone:"Asia/Taipei"}};
        return {name:"properties/123",currencyCode:"TWD"};
      },
    }});
    const app=express();app.use("/api/ga4/internal",createGa4Router({
      getCallerToken:()=>token,getUser:async id=>id===member?{id}:null,
      getMembership:async id=>({user_id:id}),load:async()=>service,
      issueConnectionUrl:id=>createGa4ConnectionUrl(id,"synthetic-pair-handoff-key-at-least-32-bytes"),
    }));
    const server=app.listen(0,"127.0.0.1");await once(server,"listening");
    const {port}=server.address() as {port:number};
    const fetcher:typeof fetch=(url,init)=>fetch(String(url).replace("https://eccal.thinkwithblack.com",`http://127.0.0.1:${port}`),init);
    const handlers=new Map<string,any>(),runtimeHandlers=new Map([["tools/list",async()=>({tools:[]})]]);
    const stub:any={server:{_requestHandlers:runtimeHandlers},
      registerTool:(name:string,_descriptor:any,handler:any)=>{handlers.set(name,handler);}};
    const scopes=["thinkwithblack.use","thinkwithblack.ga4.read"];
    const context:any={http:{authInfo:{token:"synthetic-mcp",clientId:"synthetic-client",scopes}},
      mcpReq:{requestState:()=>undefined}};
    let currentMember=member;
    registerGa4Tools(stub,{getUserId:()=>currentMember,createClient:()=>new Ga4Client(token,fetcher),
      membershipReader:{getMembership:async()=>{
        memberCalls++;return {membership:"free",membership_expires:null,credits:0,
          checked_at:new Date().toISOString(),aeo_course_purchased:false};
      }}});
    try{
      assert.equal(handlers.size,11);
      for(const [name,handler] of handlers){
        const input=name.endsWith("connection")||name.endsWith("status")?{}:{
          connection_id:c.connectionId,...(name==="ga4_list_properties"?{}:{property_id:"123"}),
          ...(name.includes("_run_")?{report:name==="ga4_run_funnel_report"?
            {funnel:{steps:[{name:"entry"}]}}:{metrics:[{name:"activeUsers"}],
              ...(name==="ga4_run_conversions_report"?{conversionSpec:{}}:{})}}:{})};
        const result=await handler(input,context);
        assert.ok(!result.isError,`${name}: ${JSON.stringify(result)}`);
        assert.ok(!JSON.stringify(result).includes(credential.accessToken));
        assert.ok(!JSON.stringify(result).includes(member));
      }
      assert.equal(memberCalls,11);
      c.status="disconnected";oldGrant=true;
      const adopted=await handlers.get("ga4_begin_connection")({},context);
      assert.ok(!adopted.isError);assert.equal(adopted.structuredContent.connection_url,null);
      c.status="disconnected";oldGrant=false;
      const handoff=await handlers.get("ga4_begin_connection")({},context);
      assert.ok(!handoff.isError);assert.ok(handoff.structuredContent.connection_url.includes("?ga4_ticket="));
      assert.ok(!handoff.structuredContent.connection_url.includes(member));
      c.status="active";
      currentMember="synthetic-foreign";
      assert.equal((await handlers.get("ga4_connection_status")({},context)).isError,true);
      currentMember=member;stale=true;
      const result=await handlers.get("ga4_get_property_details")({connection_id:c.connectionId,property_id:"123"},context);
      assert.equal(result.isError,true);assert.match(result.content[0].text,/GA4_CONNECTION_REJECTED/);
      stale=false;
      const noScope={...context,http:{authInfo:{...context.http.authInfo,scopes:["thinkwithblack.use"]}}};
      const denied=await handlers.get("ga4_connection_status")({},noScope);
      assert.ok(JSON.stringify(denied).includes("insufficient_scope"));
    }finally{server.close();await once(server,"close");}
  });
