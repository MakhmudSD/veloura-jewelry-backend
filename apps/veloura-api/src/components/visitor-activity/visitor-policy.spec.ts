import { authorizedVisit, dayBucket, MinuteBudget, signature, validVisit } from './visitor-policy';
const now = Date.parse('2026-12-29T08:00:00Z');
const secret = 'synthetic-separate-test-secret-only-000000000';
const event = { route:'catalog', referral:'github.com', country:'US', network:'192.0.2.0/24', timestamp:now };
describe('Visitor activity boundary', () => {
  it('accepts only fresh signed minimized metadata', () => {
    expect(authorizedVisit(event,signature(event,secret),secret,now)).toBe(true);
    expect(authorizedVisit(event,signature(event,secret),'wrong',now)).toBe(false);
    expect(authorizedVisit(event,signature(event,secret),secret,now+30001)).toBe(false);
    expect(authorizedVisit({...event, country:'KR'},signature(event,secret),secret,now)).toBe(false);
    expect(validVisit({...event,country:null,network:null},now)).toBe(true);
    expect(validVisit({...event,network:'2001:db8:abcd::/48'},now)).toBe(true);
  });
  it.each([
    {...event, route:'checkout'}, {...event, route:'/product?id=private'},
    {...event, referral:'https://github.com/private?secret=123'}, {...event, ip:'192.0.2.12'},
    {...event, network:'192.0.2.12'}, {...event, network:'192.0.2.12/24'},
    {...event, network:'999.0.2.0/24'}, {...event, network:'2002:c000:201::/48'}, {...event, country:'US-NY'},
  ])('rejects unapproved/private payload: %p', value => { expect(validVisit(value,now)).toBe(false); });
  it('caps attempts and expires buckets',()=>{
    const cap=new MinuteBudget(); for(let i=0;i<20;i++) expect(cap.accept(now)).toBe(true);
    expect(cap.accept(now)).toBe(false); expect(cap.accept(now+60000)).toBe(true);
    expect(dayBucket(now+123).expiresAt.getTime()).toBe(Math.floor(now/86400000)*86400000+7*86400000);
  });
});
