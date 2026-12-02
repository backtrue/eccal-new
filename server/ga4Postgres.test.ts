/**
 * Real PostgreSQL transactions, synthetic members/Google responses only.
 * Creates a private Unix-socket cluster; never reads DATABASE_URL / PG credentials.
 * Requires PostgreSQL executables on PATH. No TCP listener, no existing DB target.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { createGa4Repository, type Ga4Credential, type Ga4Connection } from "./ga4Repository";
import { createGa4ReadService } from "./ga4ReadService";
import { GA4_SCOPE, Ga4Error } from "./ga4Contracts";

const { Pool } = pg;
const available = ["initdb","pg_ctl"].every(p=>spawnSync("which",[p],{stdio:"ignore"}).status===0);
test("private PostgreSQL validates GA4 member isolation, row locking and stale-result rejection",
  {skip:!available,timeout:60000},async t=>{
    // 私人 socket 使用較短路徑，符合 PostgreSQL 路徑長度限制。
    const parent=path.resolve(tmpdir());
    const directory=await mkdtemp(path.join(parent,"ga4-pg-"));
    const data=path.join(directory,"data"),socket=path.join(directory,"socket");
    await mkdir(socket,{mode:0o700});
    const run=(command:string,args:string[])=>execFileSync(command,args,{stdio:"pipe",timeout:20000});
    run("initdb",["-D",data,"--auth=trust","--no-locale","-U","ga4_synthetic"]);
    let running=false;
    const pool=new Pool({host:socket,port:55439,user:"ga4_synthetic",password:"",
      database:"postgres",ssl:false,max:5,connectionTimeoutMillis:3000,
      options:"-c statement_timeout=5000 -c lock_timeout=3000"});
    t.after(async()=>{
      await pool.end();
      if(running)run("pg_ctl",["-D",data,"-m","immediate","-w","stop"]);
      assert.equal(path.dirname(directory),parent);
      await rm(directory,{recursive:true,force:true});
    });
    run("pg_ctl",["-D",data,"-l",path.join(directory,"postgres.log"),"-o",
      `-k '${socket.replace(/'/g, "'\\''")}' -p 55439 -c listen_addresses='' -c unix_socket_permissions=0700 -c fsync=off`,"-w","start"]);
    running=true;
    // 以合成會員驗證正式 migration 的資料表與約束
    await pool.query(`CREATE TABLE users(id varchar PRIMARY KEY);
      INSERT INTO users VALUES('synthetic-pg-a'),('synthetic-pg-b');`);
    await pool.query(await readFile(new URL("../migrations/0006_ga4_native_read.sql", import.meta.url), "utf8"));
    const credential:Ga4Credential={accessToken:"synthetic-pg-access",refreshToken:"synthetic-pg-refresh",
      expiresAt:Date.now()+3600000,subject:"synthetic-pg-google-a",clientId:"synthetic-pg-client",scopes:[GA4_SCOPE]};
    const repo=createGa4Repository(pool,"synthetic-pg-encryption-key-at-least-32-bytes",credential.clientId);
    const activate=()=>repo.locked("synthetic-pg-a",s=>s.activate("google_analytics",credential));
    const query=(c:Ga4Connection)=>{
      const startedAtMs=Date.now();
      return {userId:c.userId,connectionId:c.connectionId,generation:c.generation,propertyId:"123",
        deadline:{startedAtMs,deadlineAtMs:startedAtMs+45000}};
    };
    let request:(url:string)=>Promise<Record<string,any>>=async()=>({name:"properties/123"});
    let refreshCount=0;
    const core=createGa4ReadService({repository:repo,readSource:async()=>null,google:{
      info:async()=>({subject:credential.subject,scopes:credential.scopes,expiresAt:credential.expiresAt}),
      importToken:async()=>credential,
      refresh:async current=>{refreshCount++;await new Promise(r=>setTimeout(r,30));
        return {...current,accessToken:"synthetic-pg-new-access",expiresAt:Date.now()+3600000};},
      request:async url=>request(url),
    }});
    await t.test("member-bound encrypted storage and actual PostgreSQL constraints",async()=>{
      const a=await activate();
      assert.equal(repo.decrypt(a).subject,credential.subject);
      assert.ok(a.envelope&&!a.envelope.includes(credential.accessToken));
      const b=await repo.locked("synthetic-pg-b",s=>s.activate("google",{
        ...credential,subject:"synthetic-pg-google-b"}));
      assert.throws(()=>repo.decrypt({...b,envelope:a.envelope}),/GA4_CREDENTIAL_INVALID/);
      await assert.rejects(pool.query("UPDATE ga4_connections SET credential_envelope=NULL WHERE user_id='synthetic-pg-a'"),
        (e:any)=>e.code==="23514");
      await assert.rejects(pool.query("INSERT INTO ga4_connections(user_id) VALUES('synthetic-pg-a')"),
        (e:any)=>e.code==="23505");
    });
    await t.test("foreign member cannot use another member's connection ID",async()=>{
      const a=await activate();let calls=0;
      request=async()=>{calls++;return {name:"properties/123"};};
      await assert.rejects(core.read("get-property-details",{...query(a),userId:"synthetic-pg-b"}),/GA4_CONNECTION_REJECTED/);
      assert.equal(calls,0);
    });
    await t.test("corrupt active envelopes persist a reauthorization state before status is returned",async()=>{
      const a=await activate();
      await pool.query("UPDATE ga4_connections SET credential_envelope='synthetic-corrupt-envelope' WHERE user_id=$1",[a.userId]);
      const status=await core.status(a.userId,query(a).deadline);
      assert.equal(status.status,"reauthorization_required");assert.equal(status.generation,a.generation+1);
      const current=await repo.locked(a.userId,async s=>({...s.connection}));
      assert.equal(current.status,"reauthorization_required");assert.equal(current.envelope,null);
      assert.equal(current.provider,"google_analytics");
    });
    for(const mode of ["success","transport-error","malformed"]){
      await t.test(`committed connection change rejects an in-flight ${mode}`,async()=>{
        const a=await activate();
        let entered!:()=>void,release!:(value:any)=>void,reject!:(error:Error)=>void;
        const reached=new Promise<void>(r=>{entered=r;});
        const response=new Promise<Record<string,any>>((resolve,fail)=>{release=resolve;reject=fail;});
        request=async()=>{entered();return response;};
        const read=core.read("get-property-details",query(a));
        const rejection=assert.rejects(read,/GA4_CONNECTION_REJECTED/);
        await reached;
        await repo.locked(a.userId,s=>s.invalidate("disconnected"));
        if(mode==="transport-error")reject(new Ga4Error("GA4_UPSTREAM_UNAVAILABLE",502));
        else release(mode==="malformed"?{}:{name:"properties/123"});
        await rejection;
      });
    }
    await t.test("parallel expired-token reads serialize refresh without changing the Google account",async()=>{
      const a=await repo.locked("synthetic-pg-a",s=>s.activate("google_analytics",{...credential,expiresAt:1}));
      request=async()=>({name:"properties/123"});
      const [one,two]:any[]=await Promise.all([
        core.read("get-property-details",query(a)),core.read("get-property-details",query(a)),
      ]);
      assert.equal(one.generation,a.generation);assert.equal(two.generation,a.generation);
      assert.equal(refreshCount,1);
      const current=await repo.locked(a.userId,async s=>({...s.connection}));
      assert.equal(repo.decrypt(current).subject,credential.subject);
      assert.equal(repo.decrypt(current).accessToken,"synthetic-pg-new-access");
    });
  });
