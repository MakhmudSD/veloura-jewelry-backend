import { INestApplication, ValidationPipe, UseGuards, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { ApolloDriver } from '@nestjs/apollo';
import { WsAdapter } from '@nestjs/platform-ws';
import * as request from 'supertest';
import { WebSocket } from 'ws';
import { AddressInfo } from 'net';
import { Types } from 'mongoose';
import { AuthService } from './auth.service';
import { WithoutGuard } from './guards/without.guard';
import { RolesGuard } from './guards/roles.guard';
import { Roles } from './decorators/roles.decorator';
import { AuthMember } from './decorators/authMember.decorator';
import { MemberType, MemberStatus } from '../../libs/enums/member.enum';
import { Member } from '../../libs/dto/member/member';
import { MemberService } from '../member/member.service';
import { MemberResolver } from '../member/member.resolver';
import { ProductService } from '../product/product.service';
import { ProductResolver } from '../product/product.resolver';
import { MemberPrivacyResolver } from '../member/member-privacy.resolver';
import { ContactResolver } from '../contact/contact.resolver';
import { ContactService } from '../contact/contact.service';
import { NotificationResolver } from '../notification/notification.resolver';
import { NotificationService } from '../notification/notification.service';
import { NotificationGateway } from '../notification/notification.gateway';
import { formatGraphqlError } from '../../libs/format-graphql-error';
import { GRAPHQL_BUDGET, graphqlRequestBudget } from '../../libs/graphql-request-budget';
import { SocketGateway } from '../../socket/socket.gateway';
import { OrderResolver } from '../order/order.resolver';
import { OrderService } from '../order/order.service';

const ids = {
  a: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  b: 'bbbbbbbbbbbbbbbbbbbbbbbb',
  admin: 'cccccccccccccccccccccccc',
  store: 'dddddddddddddddddddddddd',
  note: 'eeeeeeeeeeeeeeeeeeeeeeee',
};
const member = (id: string, type: MemberType) => ({
  _id: new Types.ObjectId(id), memberStatus: MemberStatus.ACTIVE, memberType: type,
  memberNick: 'Synthetic member', memberPhone: 'SYNTHETIC-CONTACT',
  memberAddress: 'SYNTHETIC-ADDRESS',
});
const shopper = member(ids.a, MemberType.USER);
const store = member(ids.store, MemberType.STORE);

@Resolver()
class SyntheticPublicResolver {
  @UseGuards(WithoutGuard)
  @Query(() => Member)
  syntheticShopper() { return shopper; }

  @UseGuards(WithoutGuard)
  @Query(() => Member)
  syntheticStore() { return store; }

  @UseGuards(RolesGuard)
  @Query(() => String)
  syntheticMissingRoleMetadata() { return 'should never resolve'; }

  @Roles(MemberType.USER, MemberType.STORE)
  @UseGuards(RolesGuard)
  @Query(() => String)
  syntheticCurrentMember(@AuthMember() member: Member) {
    return `${member._id}:${member.memberNick}:${member.memberType}`;
  }
}

describe('Veloura GraphQL and WebSocket authorization boundaries (synthetic, no external DB)', () => {
  let app: INestApplication;
  const jwt = new JwtService({ secret: 'offline-test-fixture-only', signOptions: { expiresIn: '10m' } });
  let tokens: Record<string, string>;
  let accounts: Record<string, ReturnType<typeof member>>;
  const findOne = jest.fn();
  const contacts = { findAll: jest.fn(), create: jest.fn() };
  const members = { getMember: jest.fn(), getStores: jest.fn(), getAllMembersByAdmin: jest.fn() };
  const products = { getProduct: jest.fn(), getProducts: jest.fn() };
  const orderService = {
    createOrder:jest.fn(),abandonOrderAttempt:jest.fn(),getMyOrders:jest.fn(),updateOrder:jest.fn(),
    getOrderByAdmin:jest.fn(),getOrdersByAdmin:jest.fn(),processOrderByAdmin:jest.fn(),finishOrderByAdmin:jest.fn(),cancelOrderByAdmin:jest.fn(),
  };
  const aggregate = jest.fn();
  const update = jest.fn();
  const remove = jest.fn();
  const sockets: WebSocket[] = [];
  let base: string;

  beforeAll(async () => {
    tokens = {
      a: await jwt.signAsync({ _id: ids.a, memberType: MemberType.ADMIN }), // stale role claim
      b: await jwt.signAsync({ _id: ids.b, memberType: MemberType.USER }),
      admin: await jwt.signAsync({ _id: ids.admin, memberType: MemberType.USER }), // stale lower role
      store: await jwt.signAsync({ _id:ids.store, memberType:MemberType.STORE }),
      incomplete: await jwt.signAsync({ memberType: MemberType.ADMIN }),
      expired: await jwt.signAsync({ _id: ids.a }, { expiresIn: -1 }),
    };
    const module = await Test.createTestingModule({
      imports: [GraphQLModule.forRoot({ driver: ApolloDriver, autoSchemaFile: true, formatError: formatGraphqlError, allowBatchedHttpRequests:false, parseOptions:{maxTokens:GRAPHQL_BUDGET.parsedTokens}, validationRules:[graphqlRequestBudget] })],
      providers: [
        AuthService, ContactResolver, NotificationResolver, NotificationService, NotificationGateway,
        SocketGateway, MemberPrivacyResolver, SyntheticPublicResolver, OrderResolver, MemberResolver, ProductResolver,
        { provide: MemberService, useValue: members },
        { provide: ProductService, useValue: products },
        { provide: OrderService,useValue:orderService },
        { provide: JwtService, useValue: jwt },
        { provide: getModelToken('Member'), useValue: { findOne } },
        { provide: getModelToken('Notification'), useValue: { aggregate, findOneAndUpdate: update, findOneAndDelete: remove } },
        { provide: ContactService, useValue: contacts },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe());
    app.useWebSocketAdapter(new WsAdapter(app));
    await app.listen(0, '127.0.0.1');
    base = 'ws://127.0.0.1:' + (app.getHttpServer().address() as AddressInfo).port;
  });

  beforeEach(() => {
    accounts = { [ids.a]: shopper, [ids.b]: member(ids.b, MemberType.USER), [ids.admin]: member(ids.admin, MemberType.ADMIN),[ids.store]:store };
    findOne.mockReset().mockImplementation(({ _id, memberStatus }) => ({
      select: () => ({ lean: () => ({ exec: async () => {
        const found = accounts[String(_id)];
        return found?.memberStatus === memberStatus ? found : null;
      } }) }),
    }));
    members.getMember.mockReset().mockImplementation(async (_viewer, target) => accounts[String(target)]);
    members.getStores.mockReset().mockResolvedValue({ list: [store], metaCounter: [{ total: 1 }] });
    members.getAllMembersByAdmin.mockReset().mockResolvedValue({ list: [shopper, store], metaCounter: [{ total: 2 }] });
    products.getProduct.mockReset().mockResolvedValue({ _id: ids.note, memberData: store });
    products.getProducts.mockReset().mockResolvedValue({ list: [{ _id: ids.note, memberData: store }], metaCounter: [{ total: 1 }] });
    contacts.findAll.mockReset().mockResolvedValue([]);
    for(const mock of Object.values(orderService))mock.mockReset().mockResolvedValue({_id:ids.note});
    orderService.getOrdersByAdmin.mockResolvedValue([]);
    contacts.create.mockReset().mockResolvedValue({ _id: ids.note, name: 'Synthetic', email: 'fixture@example.test', subject: 'Fixture', message: 'Fixture' });
    aggregate.mockReset().mockReturnValue({ exec: async () => [{ list: [], metaCounter: [{ total: 0 }] }] });
    update.mockReset().mockImplementation(filter => Promise.resolve(String(filter.receiverId) === ids.a ? { _id: ids.note } : null));
    remove.mockReset().mockImplementation(filter => Promise.resolve(String(filter.receiverId) === ids.a ? {} : null));
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.terminate();
  });
  afterAll(async () => { await app?.close(); });

  async function gql(query: string, token?: string, raw = false) {
    const req = request(app.getHttpServer()).post('/graphql').send({ query });
    if (token) req.set('Authorization', raw ? token : 'Bearer ' + token);
    return (await req.expect(200)).body;
  }

  it.each([undefined, 'expired', 'incomplete', 'malformed'])('denies contacts before DB service for %s', async (which) => {
    const response = await gql('{ findAllContacts { _id } }', which ? tokens[which] ?? 'bad-token' : undefined);
    expect(response.errors[0].extensions.code).toBe('UNAUTHENTICATED');
    expect(contacts.findAll).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('rejects excessive GraphQL root aliases before resolving protected fields', async () => {
    const query = '{ '+Array.from({length:11},(_,i)=>'a'+i+':findAllContacts { _id }').join(' ')+' }';
    const response = await request(app.getHttpServer()).post('/graphql').set('Authorization','Bearer '+tokens.admin).send({query}).expect(400);
    expect(response.body.errors[0].extensions.code).toBe('GRAPHQL_VALIDATION_FAILED');
    expect(contacts.findAll).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });
  it('checks current account roles and blocks stale or revoked admin access', async () => {
    expect((await gql('{ findAllContacts { _id } }', tokens.a)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect(contacts.findAll).not.toHaveBeenCalled();
    expect((await gql('{ findAllContacts { _id } }', tokens.admin)).data.findAllContacts).toEqual([]);
    expect(contacts.findAll).toHaveBeenCalledTimes(1);
    accounts[ids.admin] = { ...accounts[ids.admin], memberStatus: MemberStatus.BLOCK };
    expect((await gql('{ findAllContacts { _id } }', tokens.admin)).errors[0].extensions.code).toBe('UNAUTHENTICATED');
    expect(contacts.findAll).toHaveBeenCalledTimes(1);
  });

  it('fails closed when role metadata is absent and preserves the current Member projection used by existing role checks', async () => {
    const missing = await gql('{ syntheticMissingRoleMetadata }', tokens.a);
    expect(missing.errors[0].extensions.code).toBe('FORBIDDEN');
    const current = await gql('{ syntheticCurrentMember }', tokens.a);
    expect(current.data.syntheticCurrentMember).toBe(ids.a + ':Synthetic member:USER');
  });

  it('blocks non-Bearer headers and preserves the unauthenticated contact submission', async () => {
    expect((await gql('{ findAllContacts { _id } }', 'Basic ' + tokens.admin, true)).errors[0].extensions.code).toBe('UNAUTHENTICATED');
    const submitted = await gql('mutation { createContact(createContactInput:{ name:"Synthetic", email:"fixture@example.test", subject:"Fixture", message:"Fixture" }) { _id } }');
    expect(submitted.data.createContact._id).toBe(ids.note);
    expect(contacts.create).toHaveBeenCalledTimes(1);
  });

  it('keeps existing createOrder clients and accepts optional requestId only from USER role', async () => {
    const base='mutation { createOrder(input:[{productId:"'+ids.note+'",itemQuantity:1,itemPrice:1}]';
    expect((await gql(base+') { _id } }',tokens.a)).data.createOrder._id).toBe(ids.note);
    expect(orderService.createOrder.mock.calls[0][2]).toBeUndefined();
    const key='12ab3456-7890-4abc-8def-0123456789ab';
    expect((await gql(base+',requestId:"'+key+'") { _id } }',tokens.a)).data.createOrder._id).toBe(ids.note);
    expect(orderService.createOrder.mock.calls[1][2]).toBe(key);
    expect((await gql(base+') { _id } }',tokens.store)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect(orderService.createOrder).toHaveBeenCalledTimes(2);
  });

  it('permits explicit recovery only for an authenticated USER and returns the typed resolution',async()=>{
    const key='12ab3456-7890-4abc-8def-0123456789ab';
    const mutation='mutation { abandonOrderAttempt(requestId:"'+key+'") { status order { _id orderTotal } } }';
    for(const token of [tokens.store,tokens.admin])expect((await gql(mutation,token)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect((await gql(mutation)).errors[0].extensions.code).toBe('UNAUTHENTICATED');
    expect(orderService.abandonOrderAttempt).not.toHaveBeenCalled();
    orderService.abandonOrderAttempt.mockResolvedValueOnce({status:'ABANDONED'});
    expect((await gql(mutation,tokens.a)).data.abandonOrderAttempt).toEqual({status:'ABANDONED',order:null});
    expect(String(orderService.abandonOrderAttempt.mock.calls[0][0])).toBe(ids.a);
    expect(orderService.abandonOrderAttempt.mock.calls[0][1]).toBe(key);
    orderService.abandonOrderAttempt.mockResolvedValueOnce({status:'COMMITTED',order:{_id:ids.note,orderTotal:430000}});
    expect((await gql(mutation,tokens.a)).data.abandonOrderAttempt).toEqual({status:'COMMITTED',order:{_id:ids.note,orderTotal:430000}});
  });
  it('denies buyer/store access to all admin fulfillment actions before services and passes current admin identity', async () => {
    for(const name of ['processOrderByAdmin','finishOrderByAdmin','cancelOrderByAdmin'] as const) {
      const mutation='mutation { '+name+'(orderId:"'+ids.note+'") { _id } }';
      for(const token of [tokens.a,tokens.store])expect((await gql(mutation,token)).errors[0].extensions.code).toBe('FORBIDDEN');
      expect(orderService[name]).not.toHaveBeenCalled();
      expect((await gql(mutation,tokens.admin)).data[name]._id).toBe(ids.note);
      expect(String(orderService[name].mock.calls[0][0])).toBe(ids.admin);
    }
    const list='{ getOrdersByAdmin(input:{page:1,limit:10}) { _id } }';
    expect((await gql(list,tokens.store)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect(orderService.getOrdersByAdmin).not.toHaveBeenCalled();
    expect((await gql(list,tokens.admin)).data.getOrdersByAdmin).toEqual([]);
    const detail='{ getOrderByAdmin(orderId:"'+ids.note+'") { _id } }';
    expect((await gql(detail,tokens.a)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect((await gql(detail,tokens.admin)).data.getOrderByAdmin._id).toBe(ids.note);
    orderService.getOrderByAdmin.mockResolvedValue({_id:ids.note,inventoryState:'RESERVED'});
    expect((await gql('{ getOrderByAdmin(orderId:"'+ids.note+'") { inventoryState } }',tokens.admin)).data.getOrderByAdmin.inventoryState).toBe('RESERVED');
    const forged='mutation { updateOrder(input:{orderId:"'+ids.note+'",orderStatus:CANCEL,inventoryState:RESERVED}) { _id } }';
    await request(app.getHttpServer()).post('/graphql').set('Authorization','Bearer '+tokens.a).send({query:forged}).expect(400);
    expect(orderService.updateOrder).not.toHaveBeenCalled();
  });

  it('rejects arbitrary direct notification creation for members while retaining admin notices', async () => {
    const service = app.get(NotificationService);
    const create = jest.spyOn(service, 'createNotification').mockResolvedValue({ _id: ids.note } as any);
    const query = 'mutation { createNotification(input:{notificationType:NOTICE,notificationGroup:MEMBER,notificationTitle:"Synthetic",receiverId:"'+ids.b+'",authorId:"'+ids.b+'"}) { _id } }';
    try {
      expect((await gql(query, tokens.a)).errors[0].extensions.code).toBe('FORBIDDEN');
      expect(create).not.toHaveBeenCalled();
      expect((await gql(query, tokens.admin)).data.createNotification._id).toBe(ids.note);
      expect(String(create.mock.calls[0][0].authorId)).toBe(ids.admin);
    } finally { create.mockRestore(); }
  });
  it('rejects external notification owner or excessive pagination before an aggregation, preserves own owner', async () => {
    const result = await gql('{ getNotifications(input:{page:1,limit:10,search:{ownerId:"'+ids.b+'"}}) { total } }', tokens.a);
    expect(result.errors[0].extensions.code).toBe('FORBIDDEN');
    expect(aggregate).not.toHaveBeenCalled();
    const excessive = await gql('{ getNotifications(input:{page:1,limit:101}) { total } }', tokens.a);
    expect(excessive.errors[0].extensions.code).toBe('BAD_REQUEST');
    expect(aggregate).not.toHaveBeenCalled();
    const own = await gql('{ getNotifications(input:{page:1,limit:10,search:{ownerId:"'+ids.a+'"}}) { total } }', tokens.a);
    expect(own.data.getNotifications.total).toBe(0);
    expect(String(aggregate.mock.calls[0][0][0].$match.receiverId)).toBe(ids.a);
  });

  it('scopes notification read and delete to recipient in the atomic model filters', async () => {
    const read = 'mutation { markNotificationRead(notificationId:"'+ids.note+'") { _id } }';
    const del = 'mutation { deleteNotificationById(id:"'+ids.note+'") { success message } }';
    expect((await gql(read, tokens.b)).errors[0].message).toBe('Notification not found');
    expect(update.mock.calls[0][0]).toMatchObject({ _id: ids.note });
    expect(String(update.mock.calls[0][0].receiverId)).toBe(ids.b);
    expect((await gql(del, tokens.b)).data.deleteNotificationById.success).toBe(false);
    expect(String(remove.mock.calls[0][0].receiverId)).toBe(ids.b);
    expect((await gql(read, tokens.a)).data.markNotificationRead._id).toBe(ids.note);
    expect((await gql(del, tokens.a)).data.deleteNotificationById.success).toBe(true);
  });

  it('redacts contacts at the actual public store lookup, list and nested product fields, preserving schema and owner/admin access', async () => {
    const selection = '_id memberNick memberPhone memberAddress';
    const query = '{ getMember(memberId:"'+ids.store+'") { '+selection+' } '
      + 'getStores(input:{page:1,limit:10,search:{}}) { list { '+selection+' } } '
      + 'getProduct(productId:"'+ids.note+'") { memberData { '+selection+' } } '
      + 'getProducts(input:{page:1,limit:10,search:{}}) { list { memberData { '+selection+' } } } }';
    const expected = (canRead: boolean) => ({
      _id: ids.store, memberNick: 'Synthetic member',
      memberPhone: canRead ? 'SYNTHETIC-CONTACT' : '',
      memberAddress: canRead ? 'SYNTHETIC-ADDRESS' : null,
    });
    for (const token of [undefined, tokens.a, tokens.b, tokens.expired, tokens.incomplete, 'invalid', tokens.store, tokens.admin]) {
      const result = await gql(query, token);
      expect(result.errors).toBeUndefined();
      const target = expected(token === tokens.store || token === tokens.admin);
      expect(result.data.getMember).toEqual(target);
      expect(result.data.getStores.list).toEqual([target]);
      expect(result.data.getProduct.memberData).toEqual(target);
      expect(result.data.getProducts.list).toEqual([{ memberData: target }]);
    }
    accounts[ids.admin] = { ...accounts[ids.admin], memberStatus: MemberStatus.BLOCK };
    expect((await gql(query, tokens.admin)).data.getMember).toEqual(expected(false));
    expect(store.memberPhone).toBe('SYNTHETIC-CONTACT');
    expect(store.memberAddress).toBe('SYNTHETIC-ADDRESS');
  });

  it('protects shopper contacts and preserves the authorized admin member list', async () => {
    const query = '{ getMember(memberId:"'+ids.a+'") { memberPhone memberAddress } }';
    const privateContact = { memberPhone: '', memberAddress: null };
    const ownContact = { memberPhone: 'SYNTHETIC-CONTACT', memberAddress: 'SYNTHETIC-ADDRESS' };
    for (const token of [undefined, tokens.b, tokens.expired, tokens.store]) {
      expect((await gql(query, token)).data.getMember).toEqual(privateContact);
    }
    expect((await gql(query, tokens.a)).data.getMember).toEqual(ownContact);
    const adminQuery = '{ getAllMembersByAdmin(input:{page:1,limit:10,search:{}}) { list { memberPhone memberAddress } } }';
    expect((await gql(adminQuery, tokens.a)).errors[0].extensions.code).toBe('FORBIDDEN');
    expect(members.getAllMembersByAdmin).not.toHaveBeenCalled();
    expect((await gql(adminQuery, tokens.admin)).data.getAllMembersByAdmin.list).toEqual([ownContact, ownContact]);
  });

  async function open(path: string, origin?: string) {
    const socket = new WebSocket(base + path, origin ? { origin } : undefined);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    return socket;
  }
  function nextMessage(socket: WebSocket): Promise<any> {
    return new Promise(resolve => socket.once('message', data => resolve(JSON.parse(String(data)))));
  }
  function nextClose(socket: WebSocket): Promise<number> {
    return new Promise(resolve => socket.once('close', resolve));
  }

  it('requires first-message JWT, ignores URL identity, isolates recipients and rechecks account status on delivery', async () => {
    const gateway = app.get(NotificationGateway);
    const a = await open('/ws?userId=' + ids.b, 'http://localhost:3000');
    const ack = nextMessage(a);
    a.send(JSON.stringify({ kind: 'authenticate', token: tokens.a, userId: ids.b }));
    expect(await ack).toEqual({ kind: 'authenticated' });
    const b = await open('/ws');
    const ackB = nextMessage(b);
    b.send(JSON.stringify({ kind: 'authenticate', token: tokens.b }));
    await ackB;
    const seenB = jest.fn();
    b.on('message', seenB);
    const note = nextMessage(a);
    await gateway.sendNotification(ids.a, { kind: 'notification:new', title: 'Synthetic' });
    expect(await note).toEqual({ kind: 'notification:new', title: 'Synthetic' });
    expect(seenB).not.toHaveBeenCalled();
    accounts[ids.a] = { ...shopper, memberStatus: MemberStatus.BLOCK };
    const closed = nextClose(a);
    await gateway.sendNotification(ids.a, { kind: 'notification:new' });
    expect(await closed).toBe(1008);
  });

  it('denies an untrusted browser Origin before opening a notification socket', async () => {
    const socket = new WebSocket(base + '/ws', { origin: 'https://untrusted.example' });
    sockets.push(socket);
    const error = await new Promise<Error>(resolve => socket.once('error', resolve));
    expect(error.message).toContain('403');
  });

  it.each(['/WS','/ws/','/w%73'])('does not route a differently encoded/cased WebSocket path %s', async path => {
    const socket=new WebSocket(base+path,{origin:'http://localhost:3000'});
    sockets.push(socket);
    const error=await new Promise<Error>((resolve,reject)=>{
      socket.once('error',resolve);
      socket.once('open',()=>reject(new Error('Unexpected WebSocket upgrade')));
    });
    expect(typeof error.message).toBe('string');
    expect(socket.readyState).not.toBe(WebSocket.OPEN);
  });

  it('fails closed for URL-only authentication and invalid JWTs', async () => {
    const urlOnly = await open('/ws?userId='+ids.a+'&token='+tokens.a);
    const close1 = nextClose(urlOnly);
    urlOnly.send(JSON.stringify({ kind: 'ping' }));
    expect(await close1).toBe(1008);
    const bad = await open('/ws');
    const close2 = nextClose(bad);
    bad.send(JSON.stringify({ kind: 'authenticate', token: 'invalid' }));
    expect(await close2).toBe(1008);
  });

  it('expires an authenticated socket without needing a new inbound request', async () => {
    const token = await jwt.signAsync({ _id: ids.a }, { expiresIn: 2 });
    const socket = await open('/ws');
    const ack = nextMessage(socket);
    socket.send(JSON.stringify({ kind: 'authenticate', token }));
    expect(await ack).toEqual({ kind: 'authenticated' });
    expect(await nextClose(socket)).toBe(1008);
  });

  it('sanitizes internal errors and retains client error code shape', () => {
    expect(formatGraphqlError({ message: 'synthetic DB password', extensions: { code: 'INTERNAL_SERVER_ERROR', stacktrace: ['secret'] } })).toEqual({
      code: 'INTERNAL_SERVER_ERROR', message: 'Something went wrong. Please try again.', extensions: { code: 'INTERNAL_SERVER_ERROR' },
    });
  });

  it('token creation does not include password or old access token', async () => {
    const auth = app.get(AuthService);
    const signed = await auth.createToken({ ...shopper, memberPassword: 'synthetic-password', accessToken: 'old-token' } as any);
    const claims = jwt.decode(signed) as any;
    expect(claims.memberPassword).toBeUndefined();
    expect(claims.accessToken).toBeUndefined();
    expect(claims._id).toBe(ids.a);
  });
});
