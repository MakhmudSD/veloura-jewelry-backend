// This opt-in test may ONLY address the dedicated disposable loopback database.
import { createConnection, Connection, Model } from 'mongoose';
import { VisitorActivity, VisitorDaySchema } from './visitor-activity.module';
import { signature } from './visitor-policy';
const allowedUris = [
  'mongodb://127.0.0.1:38174/veloura_visitor_isolated_v2_20261230',
  'mongodb://127.0.0.1:27017/veloura_visitor_ci?replicaSet=rs0&directConnection=true',
];
const uri=process.env.VISITOR_TEST_MONGO;
const suite=process.env.VISITOR_TEST_MONGO===undefined ? describe.skip : describe;
suite('Visitor storage actual Mongo concurrency/TTL index',()=>{
  let connection:Connection, model:Model<any>;
  const original=process.env.VISITOR_ACTIVITY_SECRET;
  const originalEnabled=process.env.VISITOR_ACTIVITY_ENABLED;
  const secret='synthetic-local-visitor-test-secret-12345';
  beforeAll(async()=>{
    if(!uri||!allowedUris.includes(uri))throw Error('Only explicit isolated loopback URI is permitted');
    process.env.VISITOR_ACTIVITY_SECRET=secret;
    process.env.VISITOR_ACTIVITY_ENABLED='false';
    connection=await createConnection(uri,{serverSelectionTimeoutMS:2000}).asPromise();
    model=connection.model('PortfolioVisitDay',VisitorDaySchema);
    await model.init();
    // This named isolated fixture must not contain any previous records.
    expect((await connection.db!.listCollections().toArray()).length).toBe(0);
    const inactive=new VisitorActivity(model);
    const timestamp=Date.now();
    const v={route:'home',referral:'github.com',country:null,network:null,timestamp};
    await expect(inactive.record(v,signature(v,secret),timestamp)).rejects.toThrow('Unavailable');
    expect(await inactive.latest()).toEqual({enabled:false,events:[]});
    expect((await connection.db!.listCollections().toArray()).length).toBe(0);
    process.env.VISITOR_ACTIVITY_ENABLED='true';
  });
  afterAll(async()=>{
    if(connection)await connection.close();
    if(originalEnabled===undefined)delete process.env.VISITOR_ACTIVITY_ENABLED;else process.env.VISITOR_ACTIVITY_ENABLED=originalEnabled;
    if(original===undefined)delete process.env.VISITOR_ACTIVITY_SECRET;else process.env.VISITOR_ACTIVITY_SECRET=original;
  });
  it('durable minute/hour/day caps and replay across UTC day, excludes digest from admin',async()=>{
    const day=Math.floor(Date.now()/86400000)*86400000;
    const now=day-10;
    const sample={route:'home',referral:'github.com',country:'US',network:'192.0.2.0/24',timestamp:now};
    const services=Array.from({length:25},()=>new VisitorActivity(model));
    await Promise.all(services.slice(0,10).map(s=>s.record(sample,signature(sample,secret),now+20)));
    const first=await model.findOne().lean() as unknown as {events: unknown[]} | null;
    if(!first)throw Error('Expected one daily bucket');
    expect(first.events).toHaveLength(1);
    // Each unique event has a server-signed time within the supplied synthetic UTC minute.
    // 25 parallel app instances per minute: the database admits 20, then at most
    // 100 per hour for six requested minutes, and 500 for the entire day.
    for(let h=0;h<6;h++){
      for(let m=0;m<6;m++){
        const time=day+h*3600000+m*60000+1000;
        await Promise.all(services.map((service,i)=>{
          const v={...sample,timestamp:time+i};
          return service.record(v,signature(v,secret),time+100);
        }));
      }
    }
    const docs=await model.find().sort({_id:1}).lean() as unknown as {events:{replayDigest:string}[],minutes:Record<string,number>,hours:Record<string,number>}[];
    expect(docs).toHaveLength(2);
    expect(docs[0].events).toHaveLength(1);
    const current=docs[1];
    expect(current.events).toHaveLength(500);
    expect(new Set(current.events.map(e=>e.replayDigest)).size).toBe(500);
    expect(Object.values(current.minutes).every(v=>v<=20)).toBe(true);
    expect(Object.values(current.hours).every(v=>v<=100)).toBe(true);
    expect(Object.values(current.hours).filter(v=>v===100)).toHaveLength(5);
    const latest=await services[0].latest(day+6*3600000);
    expect(latest.events).toHaveLength(100);
    expect(latest.events.every(v=>!('replayDigest'in v))).toBe(true);
    const indexes=await model.collection.indexes();
    expect(indexes.some(i=>i.key.expiresAt===1&&i.expireAfterSeconds===0)).toBe(true);
  },40000);
});
