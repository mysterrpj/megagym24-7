const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const api = require('../lib/index');
const {proof} = require('../lib/directYape');
const ctx = {auth:{uid:'manager', token:{email:'admin@fitia.com'}}};
const messages = [];

test('WhatsApp: horarios de personalizados no se confunden con horario general', async () => {
    const {processMessage} = require('../lib/bot/messageProcessor');
    for (const query of ['entrenamiento personalizado', '¿Horarios de entrenamiento personalizado?']) {
        const answer = await processMessage(null, '912345678', query);
        for (const fragment of ['lunes a sábado','6:30','8:00','9:30','11:00','5 personas','S/ 8','alumnos y externos','https://fit-ia-megagym.web.app/entrenamiento-personalizado']) assert.ok(answer.includes(fragment));
    }
});
test('WhatsApp: elegir plan y reportar operación sin autoaprobar',async()=>{
    const {directYapeReply} = require('../lib/bot/directYapeChat');
    const history = [], runtime = {trace:[]};
    async function chat(text) {
        const content = await directYapeReply({text,original:text,phone:'912345678',history,test:runtime});
        history.push({role:'assistant',content});
        return content;
    }
    assert.match(await chat('quiero pagar por yape normal'),/70.*120.*150/);
    assert.match(await chat('2 meses'),/120.00[\s\S]*Copiar número/);
    assert.match(await chat('operacion 12345678'),/pendiente de revisión/);
    assert.equal(runtime.trace.at(-1).name,'submitDirectYape');
});
test('renovación: pregunta por los tres planes y conserva la elección al escoger Yape', async () => {
    const {renewalQuestion,directYapeReply} = require('../lib/bot/directYapeChat');
    assert.match(renewalQuestion,/1 Mes S\/ 70.*2 Meses S\/ 120.*3 Meses Promo S\/ 150/);
    const history = [{role:'assistant',content:renewalQuestion}];
    const chat = text => directYapeReply({text,original:text,phone:'912345678',history,test:{trace:[]}});
    history.push({role:'assistant',content:await chat('3')});
    assert.match(await chat('yape directo'),/3 meses[\s\S]*150.00/);
});
const records = new Map();
test.beforeEach(() => { records.clear(); messages.length = 0; });
const insert = (ref, value) => records.set(ref.path,value);
const update = (ref, value) => insert(ref,{...records.get(ref.path),...value});
function doc(path) {
    const ref = {path,id:path.split('/').pop(),update:v=>update(ref,v),collection:name=>collection(path+'/'+name)};
    ref.get = async () => ({ref,id:ref.id, exists:records.has(path),get:k=>records.get(path)?.[k],data:()=>records.get(path)});
    return ref;
}
let seq = 0;
const collection = name => ({doc:(id=String(++seq).padStart(20,'0'))=>doc(name+'/'+id),add:async v=>insert(collection(name).doc(),v)});
const firestore = () => ({collection,doc,runTransaction:fn=>fn({get:r=>r.get(),getAll:(...refs)=>Promise.all(refs.map(r=>r.get())),create:insert,set:insert,update,delete:r=>records.delete(r.path)})});
Object.assign(firestore,{Timestamp:admin.firestore.Timestamp,FieldValue:admin.firestore.FieldValue});
Object.defineProperty(admin,'firestore',{value:firestore,configurable:true});
require('twilio');
require.cache[require.resolve('twilio')].exports = () => ({messages:{create:async msg=>{messages.push(msg);return {sid:'mock'};}}});
const phone = '912345678';
const data = {memberId:'ana',phone,months:2,code:'12345678'};
const member = 'members/ana';

test('rechazo: motivo, aviso único e historial de WhatsApp sin cambio de membresía',async()=>{
    const original = {name:'Ana',phone,endDate:'2026-01-31'};
    records.set(member,original);
    const report = await api.submitDirectYape.run(data,{});
    const input = {...report,approve:false,rejectionReason:'El número de destino es distinto.'};
    const result = await api.reviewDirectYape.run(input,ctx);
    assert.equal(result.rejectionSent,true);
    assert.equal(records.get(member),original);
    const sent = messages.at(-1);
    assert.equal(sent.to,'whatsapp:+51'+phone);
    for (const part of ['Pago por Yape no aprobado',input.rejectionReason,'S/ 120.00','Plan de 2 meses','no renovó','/pagar?']) assert.ok(sent.body.includes(part));
    const log = [...records.values()].find(row=>row.source==='direct_yape_rejection');
    assert.equal(log.content,sent.body);
    assert.equal(log.paymentReference,report.id);
    await assert.rejects(api.reviewDirectYape.run(input,ctx),{code:'failed-precondition'});
    assert.equal(messages.length,2);
});

test('fallo de WhatsApp no revierte el rechazo ni registra un envío exitoso',async t=>{
    records.set(member,{name:'Ana',phone});
    const report = await api.submitDirectYape.run(data,{});
    const mod = require.cache[require.resolve('twilio')];
    const previous = mod.exports;
    t.after(()=>{mod.exports=previous});
    mod.exports=()=>({messages:{create:async()=>{throw Error('offline')}}});
    const result = await api.reviewDirectYape.run({...report,approve:false},ctx);
    assert.equal(result.rejectionSent,false);
    assert.equal(records.get('directYapeRequests/'+report.id).status,'rejected');
    assert.ok(![...records.values()].some(row=>row.source==='direct_yape_rejection'));
});

test('el bot consulta el último reporte del socio y la vigencia y saldo actuales',async()=>{
    const {processMessage} = require('../lib/bot/messageProcessor');
    const latest = {memberId:'ana',phone,months:1,amount:70,createdAt:2,status:'pending'};
    const reports = [{...latest,phone:'911111111',createdAt:3,amount:888}, latest, {...latest,createdAt:1,amount:999}];
    const db = {collection(name){return {where(field,op,value){
        if(name==='members') return {limit:()=>({get:async()=>({empty:false,docs:[{id:'ana',data:()=>({phone,endDate:'2099-01-31',debt:35})}]})})};
        assert.deepEqual([name,field,op,value],['directYapeRequests','memberId','==','ana']);
        return {get:async()=>({docs:reports.map(r=>({data:()=>r}))})};
    }}}};
    const ask = text=>processMessage(db,'+51'+phone,text);
    assert.match(await ask('¿Se aprobó mi pago?'),/70.00.*pendiente de verificación.*voucher/);
    latest.status='rejected'; latest.rejectionReason='Operación no encontrada';
    const rejection = await ask('¿Ya revisaron mi Yape?');
    assert.match(rejection,/Pago por Yape no aprobado[\s\S]*Operación no encontrada[\s\S]*\/pagar/);
    assert.equal(rejection.split('\n').length,3);
    latest.status='approved'; latest.receivedAmount=22;
    assert.match(await ask('estado de mi pago'),/22.00.*aprobado[\s\S]*31\/01\/2099[\s\S]*35.00/);
    reports.length=0;
    assert.match(await ask('¿Recibieron mi abono?'),/No encontré reportes/);
});

test('validación de comprobante y acceso administrativo',async()=>{
    assert.throws(()=>proof({code:'123'}));
    assert.throws(()=>proof({image:'data:image/png;base64,AAAA'}));
    assert.equal(proof({code:' op-1234 '}).code,'OP-1234');
    assert.deepEqual(await api.getDirectYape.run({},{}),{number:'927038012',holder:'Robert'});
    await assert.rejects(api.saveDirectYape.run({},{}),{code:'permission-denied'});
    await assert.rejects(api.listDirectYape.run({},{}),{code:'permission-denied'});
});
test('un solo aviso, aprobación y voucher por operación; el cliente no fija el precio',async()=>{
    records.set(member,{name:'Ana',phone,endDate:'2099-01-01'});
    const submitted = await api.submitDirectYape.run({...data,amount:1},{});
    assert.deepEqual(await api.submitDirectYape.run(data,{}),submitted);
    assert.equal(messages.length,1);
    assert.match(messages[0].body,/120.00/);
    assert.equal(records.get(member).endDate,'2099-01-01');
    const input = {...submitted,approve:true};
    await assert.rejects(api.reviewDirectYape.run(input,{}),{code:'permission-denied'});
    assert.deepEqual(await api.reviewDirectYape.run(input,ctx),{voucherSent:true});
    assert.equal(records.get(member).startDate,'2099-01-02');
    assert.equal(records.get(member).amountPaid,120);
    assert.equal(records.get('payments/'+input.id).receiptSnapshot.method,'Yape / Plin');
    await assert.rejects(api.reviewDirectYape.run(input,ctx),{code:'failed-precondition'});
    await assert.rejects(api.submitDirectYape.run(data,{}),{code:'already-exists'});
    assert.equal(messages.length,2);
    assert.equal(messages[1].to,'whatsapp:+51'+phone);
});
test('rechazar no modifica el saldo; la deuda se valida y cobra sin extender vigencia',async()=>{
    records.set(member,{name:'Ana',phone,debt:20,amountPaid:50,endDate:'2026-12-30'});
    const debt = {...data,months:0,code:'12349876',amount:20};
    await assert.rejects(api.submitDirectYape.run({...debt,amount:10},{}));
    const first = await api.submitDirectYape.run(debt,{});
    const result = await api.reviewDirectYape.run({...first,approve:false},ctx);
    assert.equal(result.rejectionSent,true);
    assert.match(messages.at(-1).body,/No pudimos validar el abono en nuestra cuenta de Yape/);
    assert.match(messages.at(-1).body,/S\/ 20.00 · Pago de deuda/);
    assert.equal(messages.at(-1).body.split('\n').length,3);
    assert.match(messages.at(-1).body,/Tu deuda no se redujo/);
    assert.equal(records.get(member).debt,20);
    const second = await api.submitDirectYape.run(debt,{});
    await api.reviewDirectYape.run({...second,approve:true},ctx);
    assert.equal(records.get(member).debt,0);
    assert.equal(records.get(member).amountPaid,70);
    assert.equal(records.get(member).endDate,'2026-12-30');
});

test('abono de 22 sobre 70, seguido de pago parcial de deuda, conserva el historial y los vouchers',async()=>{
    records.set(member,{name:'Ana',phone});
    const report = await api.submitDirectYape.run({...data,months:1,code:'880001'},{});
    const approval = {...report,approve:true};
    for (const invalid of [0,-1,70.01,1.005,NaN,Infinity,null,'22']) {
        await assert.rejects(api.reviewDirectYape.run({...approval,receivedAmount:invalid},ctx),{code:'invalid-argument'});
    }
    assert.equal(records.has('payments/'+report.id),false);
    await api.reviewDirectYape.run({...approval,receivedAmount:22},ctx);
    const m = records.get(member);
    assert.equal(m.status,'active');
    for (const row of [m,m.membershipHistory[0]]) {
        assert.deepEqual([row.planPrice,row.amountPaid,row.debt],[70,22,48]);
    }
    const payment = records.get('payments/'+report.id);
    assert.equal(payment.amount,22);
    assert.equal(payment.method,'Yape / Plin');
    for (const line of ['Recibido: S/ 22.00','Precio del plan: S/ 70.00','Saldo pendiente: S/ 48.00']) assert.ok(messages.at(-1).body.includes(line));
    const debt = await api.submitDirectYape.run({...data,months:0,amount:48,code:'880002'},{});
    await assert.rejects(api.reviewDirectYape.run({...debt,approve:true,receivedAmount:49},ctx));
    await api.reviewDirectYape.run({...debt,approve:true,receivedAmount:10.12},ctx);
    const after = records.get(member);
    assert.equal(after.endDate,m.endDate);
    for (const row of [after,after.membershipHistory[0]]) assert.deepEqual([row.amountPaid,row.debt],[32.12,37.88]);
    assert.equal(payment.receiptSnapshot.remainingBalance,48);
    assert.ok(messages.at(-1).body.includes('Saldo restante: S/ 37.88'));
});

test('el monto reportado por web es editable y no cambia la tarifa',async()=>{
    records.set(member,{name:'Ana',phone});
    const request = {...data,months:1,code:'880003',reportedAmount:22};
    await assert.rejects(api.submitDirectYape.run({...request,reportedAmount:71},{}));
    const report = await api.submitDirectYape.run(request,{});
    const path = 'directYapeRequests/'+report.id;
    assert.equal(records.get(path).amount,22);
    await api.reviewDirectYape.run({...report,approve:true,receivedAmount:25.55},ctx);
    assert.equal(records.get(path).receivedAmount,25.55);
    assert.equal(records.get(member).planPrice,70);
    assert.equal(records.get(member).debt,44.45);
});
