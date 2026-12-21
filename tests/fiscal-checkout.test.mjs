import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../electron/database/migrations.mjs";
import { createRepositories } from "../electron/database/repositories/index.mjs";
import { createFiscalCheckoutService } from "../electron/fiscal/checkoutService.mjs";
import { createWsfeAdapter, ENDPOINTS } from "../electron/fiscal/wsfeAdapter.mjs";
import { registerFiscalIpc } from "../electron/fiscal/ipc.mjs";
import { buildSinglePaymentPlan } from "../src/data/paymentLogic.js";
import fs from "node:fs";

const config = { environment: "homologation", service: "wsfev1", pointOfSale: 1,
  issuer: { cuit: "20000000001", name: "EMISOR FICTICIO", address: "Domicilio de prueba", vatCondition: "Fixture", grossIncome: "Fixture", activityStart: "2020-01-01" },
  receiverConditions: { A: [{ id: 1, description: "Fixture" }], B: [{ id: 5, description: "Fixture" }] },
  taxPolicyReviewed: true, otherTaxesConfirmedAbsent: true, vatRates: [{ id: 5, rateBasisPoints: 2100 }] };
function fixture(t, overrides = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON"); runMigrations(db);
  t.after(() => db.close());
  const repositories = createRepositories(db);
  repositories.products.save({ id:"p1", internalCode:"TEST-1", name:"Producto ficticio", category:"Prueba", unitType:"unit", salePrice:121, importedCost:50, averageCost:50, stock:10, controlsStock:true, active:true });
  db.prepare("INSERT INTO product_fiscal_profiles VALUES(?,?,?,?,?,?)").run("p1","taxed",5,2100,1,"2026-09-19");
  const input = { checkoutId:"checkout-test", invoiceType:"B", sale:{id:1,owner:"Prueba",items:[{productId:"p1",qty:1,unitPrice:121}]},
    payment:buildSinglePaymentPlan({subtotalCents:12100,method:"cash"}), receiver:{ name:"RECEPTOR FICTICIO", address:"Domicilio ficticio", docType:96,docNumber:"12345678",vatConditionId:5 } };
  const counts = { authorize:0,consult:0,print:0 };
  const approved = (r) => ({status:"authorized",number:r.number,type:r.type,pointOfSale:r.snapshot.pointOfSale,totalCents:r.snapshot.payment.totalCents,receiverDoc:r.snapshot.receiver.docNumber,date:r.date,cae:"12345678901234",expiresAt:"20990101"});
  const adapter = {environment:"homologation",lastNumber:async()=>0,
    authorize:async(r)=>{counts.authorize++; return approved(r);},
    consult:async(r)=>{counts.consult++; return approved(r);},...overrides.adapter};
  const printer = {print:async()=>{counts.print++; if(counts.print===1) throw new Error("Offline");}};
  const options = {config,adapter,printer,...overrides};
  const service = createFiscalCheckoutService(db,options);
  return {db,repositories,input,counts,approved,adapter,options,service};
}
test("missing configuration blocks preview and cannot create or finalize a sale", (t)=>{
  const f=fixture(t,{config:{},adapter:null});
  const p=f.service.preview(f.input);
  assert.equal(p.canAuthorize,false); assert.ok(p.blockers.some(x=>x.includes("emisor")));
  assert.equal(f.service.prepare(f.input).ready,false);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sales").get().n,0);
});
test("tax classification is never inferred from a price", (t)=>{
  const f=fixture(t); f.db.exec("DELETE FROM product_fiscal_profiles");
  assert.equal(f.service.preview(f.input).canAuthorize,false);
});
test("explicit A and receiver compatibility are required", (t)=>{
  const f=fixture(t);
  assert.throws(()=>f.service.preview({...f.input,invoiceType:""}));
  assert.equal(f.service.preview({...f.input,invoiceType:"A"}).canAuthorize,false);
  const p=f.service.preview({...f.input,invoiceType:"A",receiver:{...f.input.receiver,docType:80,docNumber:"20000000001",vatConditionId:1}});
  assert.equal(p.canAuthorize,true);
});
test("server rejects altered payment, stale fixed price and invalid quantity", (t)=>{
  const f=fixture(t);
  assert.throws(()=>f.service.preview({...f.input,payment:{...f.input.payment,totalCents:1}}));
  assert.throws(()=>f.service.preview({...f.input,sale:{...f.input.sale,items:[{productId:"p1",qty:1,unitPrice:1}]}}));
  assert.throws(()=>f.service.preview({...f.input,sale:{...f.input.sale,items:[{productId:"p1",qty:0,unitPrice:121}]}}));
});
test("unreviewed discount and surcharge allocation blocks issuance", (t)=>{
  const f=fixture(t);
  const p=f.service.preview({...f.input,payment:buildSinglePaymentPlan({subtotalCents:12100,method:"credit"})});
  assert.equal(p.canAuthorize,false); assert.ok(p.blockers.some(x=>x.includes("recargos")));
});
test("production and temporary modes cannot issue even with injected adapters", (t)=>{
  const f=fixture(t);
  for(const options of [{...f.options,config:{...config,environment:"production"}},{...f.options,temporaryTestMode:true}]) {
    assert.equal(createFiscalCheckoutService(f.db,options).prepare(f.input).ready,false);
  }
  assert.equal(f.counts.authorize,0);
});
test("double prepare and double authorize persist one invoice, sale and stock decrement", async(t)=>{
  const f=fixture(t);
  const a=f.service.prepare(f.input).document;
  assert.equal(f.service.prepare(f.input).document.id,a.id);
  assert.throws(()=>f.service.prepare({...f.input,receiver:{...f.input.receiver,name:"Otro"}}));
  const done=await f.service.authorize(a.id);
  assert.equal(done.status,"authorized"); assert.equal(done.commercialCommitted,true);
  await f.service.authorize(a.id);
  assert.equal(f.counts.authorize,1);
  assert.equal(f.repositories.products.get("p1").stock,9);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sales").get().n,1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sale_payments").get().n,1);
});
test("printer failure and repeated print never reauthorize or decrement stock",async(t)=>{
  const f=fixture(t); const a=f.service.prepare(f.input).document;
  await assert.rejects(()=>f.service.print(a.id));
  await f.service.authorize(a.id);
  assert.equal((await f.service.print(a.id)).printStatus,"uncertain");
  assert.equal((await f.service.print(a.id)).printStatus,"spooled");
  assert.equal(f.counts.authorize,1); assert.equal(f.repositories.products.get("p1").stock,9);
});
test("timeout after server approval recovers by consultation after service restart",async(t)=>{
  const f=fixture(t);
  f.adapter.authorize=async()=>{f.counts.authorize++;throw new Error("Timeout including secret");};
  const a=f.service.prepare(f.input).document;
  assert.equal((await f.service.authorize(a.id)).status,"uncertain");
  assert.equal(f.db.prepare("SELECT count(*) n FROM sales").get().n,0);
  const restarted=createFiscalCheckoutService(f.db,f.options);
  assert.equal((await restarted.authorize(a.id)).status,"uncertain"); // no resend
  assert.equal((await restarted.recover(a.id)).status,"authorized");
  assert.equal(f.counts.authorize,1);assert.equal(f.counts.consult,1);
  assert.equal(JSON.stringify(restarted.get(a.id)).includes("secret"),false);
});
test("missing consultation and malformed authorization never close a sale",async(t)=>{
  const f=fixture(t);
  f.adapter.authorize=async()=>({status:"authorized",cae:"bad"});
  f.adapter.consult=async()=>({status:"uncertain"});
  const a=f.service.prepare(f.input).document;
  assert.equal((await f.service.authorize(a.id)).status,"uncertain");
  assert.equal((await f.service.recover(a.id)).status,"uncertain");
  assert.equal(f.repositories.products.get("p1").stock,10);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sales").get().n,0);
});

test("a late uncertain consultation cannot undo a recovered authorization", async (t) => {
  const f = fixture(t);
  f.adapter.authorize = async () => ({ status: "uncertain" });
  const { id } = f.service.prepare(f.input).document;
  assert.equal((await f.service.authorize(id)).status, "uncertain");

  const { promise, resolve } = Promise.withResolvers();
  const slowRecovery = createFiscalCheckoutService(f.db, {
    ...f.options,
    adapter: { ...f.adapter, consult: () => promise },
  });
  const pending = slowRecovery.recover(id);
  const recovered = await f.service.recover(id);
  resolve({ status: "uncertain" });

  assert.equal(recovered.status, "authorized");
  assert.equal(recovered.commercialCommitted, true);
  assert.deepEqual(await pending, recovered);
  assert.equal(f.repositories.products.get("p1").stock, 9);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sales").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sale_payments").get().n, 1);
});
test("uncertain sequence blocks another sale even from another service instance",async(t)=>{
  const f=fixture(t); f.adapter.authorize=async()=>({status:"uncertain"});
  const a=f.service.prepare(f.input).document;
  await f.service.authorize(a.id);
  const other=createFiscalCheckoutService(f.db,f.options);
  const b=other.prepare({...f.input,checkoutId:"second-checkout"}).document;
  await assert.rejects(()=>other.authorize(b.id));
  assert.equal(other.get(b.id).status,"prepared");
});
test("rejected invoice leaves commercial sale and stock unchanged",async(t)=>{
  const f=fixture(t);f.adapter.authorize=async()=>({status:"rejected"});
  const a=f.service.prepare(f.input).document;
  assert.equal((await f.service.authorize(a.id)).status,"rejected");
  await f.service.authorize(a.id);
  assert.equal(f.repositories.products.get("p1").stock,10);
  assert.equal(f.db.prepare("SELECT count(*) n FROM sales").get().n,0);
});
test("saved authorization survives commercial transaction failure and recovery",async(t)=>{
  const f=fixture(t);const a=f.service.prepare(f.input).document;
  f.db.exec("CREATE TRIGGER stop_sale BEFORE INSERT ON sales BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END");
  const result=await f.service.authorize(a.id);
  assert.equal(result.status,"authorized");assert.equal(result.commercialCommitted,false);
  assert.equal(f.repositories.products.get("p1").stock,10);
  f.db.exec("DROP TRIGGER stop_sale");
  assert.equal((await f.service.recover(a.id)).commercialCommitted,true);
  assert.equal(f.counts.authorize,1);assert.equal(f.repositories.products.get("p1").stock,9);
});
test("concurrent clicks do not authorize twice",async(t)=>{
  const f=fixture(t);let release;
  const wait=new Promise(r=>release=r);
  f.adapter.authorize=async(r)=>{f.counts.authorize++;await wait;return f.approved(r);};
  const a=f.service.prepare(f.input).document;
  const pending=f.service.authorize(a.id);
  await assert.rejects(()=>f.service.authorize(a.id));
  release(); await pending; assert.equal(f.counts.authorize,1);
});
test("IPC verifies trusted main frame, arity and redacts exceptions",async()=>{
  const handlers=new Map();
  const service={configuration:()=>({productionEnabled:false}),authorize:()=>{throw new Error("secret-token");}};
  registerFiscalIpc({handle:(k,v)=>handlers.set(k,v)},service,(e)=>e.trusted);
  assert.equal((await handlers.get("fiscal:configuration")({trusted:false})).ok,false);
  assert.equal((await handlers.get("fiscal:configuration")({trusted:true},"extra")).ok,false);
  assert.equal((await handlers.get("fiscal:configuration")({trusted:true})).ok,true);
  const result=await handlers.get("fiscal:authorize")({trusted:true},"id");
  assert.equal(result.ok,false);assert.equal(result.error.includes("secret"),false);
});
test("WSFE endpoints and auth scopes cannot be selected from a request",async()=>{
  const calls=[];
  const adapter=createWsfeAdapter({environment:"homologation",getAuth:async()=>({environment:"homologation",Token:"private",Sign:"private",Cuit:"20000000001"}),
    transport:async(x)=>{calls.push(x);return {CbteNro:12};}});
  assert.equal(await adapter.lastNumber({pointOfSale:1,type:6}),12);
  assert.equal(calls[0].endpoint,ENDPOINTS.homologation);
  const wrong=createWsfeAdapter({environment:"production",getAuth:async()=>({environment:"homologation"}),transport:async()=>assert.fail("must not call")});
  await assert.rejects(()=>wrong.lastNumber({pointOfSale:1,type:6}));
});
test("button 2 implementation and callback remain byte-identical to the baseline",()=>{
  // Git stores both files with LF; a Windows checkout may turn them into CRLF. Compare the code, not the checkout.
  const lf=(text)=>text.replace(/\r\n/g,"\n");
  const before=lf(fs.readFileSync(new URL("./fixtures/button2-baseline.txt",import.meta.url),"utf8"));
  const app=lf(fs.readFileSync(new URL("../src/App.jsx",import.meta.url),"utf8"));
  assert.equal(app.slice(app.indexOf("  const finalizeSaleN ="),app.indexOf("  const selectFiscalOption =")),before);
  assert.ok(app.includes('onClick={() => onSelect(FISCAL_OPTION_N_LABEL)}'));
});

