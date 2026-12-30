import { VisitorActivity } from './visitor-activity.module';
import { signature, dayBucket, PER_DAY } from './visitor-policy';
describe('durable cap and replay predicate (test model, no real database)',()=>{
  it('uses a fixed signed day, replay digest predicate and atomic conditional cap; retries duplicate ID without upsert',async()=>{
    const saved=process.env.VISITOR_ACTIVITY_SECRET;
    const enabled=process.env.VISITOR_ACTIVITY_ENABLED;
    process.env.VISITOR_ACTIVITY_ENABLED='true';
    const key='synthetic-visitor-storage-secret-for-test';
    process.env.VISITOR_ACTIVITY_SECRET=key;
    try{
      const now=Date.parse('2026-12-29T23:59:59.900Z');
      const visit={route:'home',referral:'github.com',country:null,network:null,timestamp:now};
      const sig=signature(visit,key);
      const updateOne=jest.fn()
        .mockResolvedValueOnce({modifiedCount:1})
        .mockRejectedValueOnce({code:11000})
        .mockResolvedValueOnce({modifiedCount:0});
      const service=new VisitorActivity({updateOne,collection:{createIndex:jest.fn().mockResolvedValue('expiresAt_1')}} as any);
      await service.record(visit,sig,now);
      await service.record(visit,sig,now+200);
      expect(updateOne).toHaveBeenCalledTimes(3);
      const [filter,op]=updateOne.mock.calls[0];
      expect(filter._id).toBe(dayBucket(now).id);
      expect(filter['events.'+(PER_DAY-1)]).toEqual({$exists:false});
      expect(filter['events.replayDigest']).toEqual({$ne:op.$push.events.replayDigest});
      expect(updateOne.mock.calls[1][0]).toEqual(filter);
      expect(updateOne.mock.calls[2][0]).toEqual(filter);
      expect(updateOne.mock.calls[2][2]).toEqual({upsert:false});
      expect(op.$push.events.replayDigest).not.toBe(sig);
      expect(op.$setOnInsert.expiresAt).toEqual(dayBucket(now).expiresAt);
    }finally{if(enabled===undefined)delete process.env.VISITOR_ACTIVITY_ENABLED;else process.env.VISITOR_ACTIVITY_ENABLED=enabled;if(saved===undefined)delete process.env.VISITOR_ACTIVITY_SECRET;else process.env.VISITOR_ACTIVITY_SECRET=saved;}
  });
});
