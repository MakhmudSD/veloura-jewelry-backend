// This opt-in test may ONLY address the dedicated disposable loopback database.
import { createConnection, Connection, Model } from 'mongoose';
import { VisitorActivity, VisitorHourSchema } from './visitor-activity.module';
import { signature } from './visitor-policy';
const uri='mongodb://127.0.0.1:38174/veloura_visitor_isolated_20261229';
const suite=process.env.VISITOR_TEST_MONGO===undefined ? describe.skip : describe;
suite('Visitor storage actual Mongo concurrency/TTL index',()=>{
  let connection:Connection, model:Model<any>;
  const original=process.env.VISITOR_ACTIVITY_SECRET;
  const secret='synthetic-local-visitor-test-secret-12345';
  beforeAll(async()=>{
    if(process.env.VISITOR_TEST_MONGO!==uri)throw Error('Only explicit isolated loopback URI is permitted');
    process.env.VISITOR_ACTIVITY_SECRET=secret;
    connection=await createConnection(uri,{serverSelectionTimeoutMS:2000}).asPromise();
    model=connection.model('PortfolioVisitHour',VisitorHourSchema);
    await model.init();
    // This named isolated fixture must not contain any previous records.
    if(await model.countDocuments()!==0)throw Error('Expected empty synthetic database');
  });
  afterAll(async()=>{
    if(connection)await connection.close();
    if(original===undefined)delete process.env.VISITOR_ACTIVITY_SECRET;else process.env.VISITOR_ACTIVITY_SECRET=original;
  });
  it('100 durable accepted appends under concurrency, rejects replay across hour, excludes digest from admin',async()=>{
    const now=Math.floor(Date.now()/3600000)*3600000+3599990;
    const sample={route:'home',referral:'github.com',country:'US',network:'192.0.2.0/24',timestamp:now};
    const services=Array.from({length:160},()=>new VisitorActivity(model));
    await Promise.all(services.slice(0,10).map(s=>s.record(sample,signature(sample,secret),now+20)));
    const first=await model.findOne().lean() as unknown as {events: unknown[]} | null;
    if(!first)throw Error("Expected one hourly bucket");
    expect(first.events).toHaveLength(1);
    await Promise.all(services.slice(10).map((s,i)=>{
      const v={...sample,timestamp:now-i-1};
      return s.record(v,signature(v,secret),now);
    }));
    const docs=await model.find().lean();
    expect(docs).toHaveLength(1);
    expect(docs[0].events).toHaveLength(100);
    expect(new Set(docs[0].events.map(e=>e.replayDigest)).size).toBe(100);
    const latest=await services[0].latest(now+20);
    expect(latest.events).toHaveLength(100);
    expect(latest.events.every(v=>!('replayDigest'in v))).toBe(true);
    const indexes=await model.collection.indexes();
    expect(indexes.some(i=>i.key.expiresAt===1&&i.expireAfterSeconds===0)).toBe(true);
  },20000);
});
