import { Global, INestApplication, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModulesContainer } from '@nestjs/core';
import { GraphQLSchemaHost } from '@nestjs/graphql';
import { GraphQLObjectType } from 'graphql';
import { getConnectionToken } from '@nestjs/mongoose';
import { WsAdapter } from '@nestjs/platform-ws';
import { Test } from '@nestjs/testing';
import * as mongoose from 'mongoose';
import * as request from 'supertest';
import { AppModule } from './app.module';
import { DatabaseModule } from './database/database.module';
import { NotificationGateway } from './components/notification/notification.gateway';
import { NotificationModule } from './components/notification/notification.module';
import { AuthService } from './components/auth/auth.service';

// Replace only the external DB connection module. Actual application modules,
// Mongoose model factories, JWT module, guards, resolvers and gateways remain
// in the dependency graph. Unexpected model I/O fails because these fixtures
// intentionally have no query/write methods.
const models: Record<string, object> = {};
const connection = {
  models,
  model: (name: string) => models[name] ??= Object.freeze({ modelName: name }),
};

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: connection }],
  exports: [getConnectionToken()],
})
class OfflineDatabaseModule {}

describe('production API module graph (offline)', () => {
  it('boots the actual AppModule with exactly one notification gateway and no external database', async () => {
    const network = jest.spyOn(mongoose, 'createConnection').mockImplementation(() => {
      throw new Error('External MongoDB is forbidden in this test');
    });
    let app: INestApplication | undefined;
    try {
      const test = await Test.createTestingModule({ imports: [AppModule] })
        .overrideModule(DatabaseModule).useModule(OfflineDatabaseModule)
        .overrideProvider(ConfigService).useValue({
          get: (name: string) => name === 'SECRET_TOKEN' ? 'synthetic-bootstrap-fixture' : undefined,
        })
        .compile();
      app = test.createNestApplication();
      app.useWebSocketAdapter(new WsAdapter(app));
      await app.init();
      const modules = app.get(ModulesContainer);
      const owners = [...modules.values()].filter(module => module.providers.has(NotificationGateway));
      expect(owners).toHaveLength(1);
      expect(owners[0].metatype).toBe(NotificationModule);
      expect(app.get(NotificationGateway)).toBeInstanceOf(NotificationGateway);
      expect(app.get(AuthService)).toBeInstanceOf(AuthService);
      expect(models.Member).toBeDefined();
      expect(network).not.toHaveBeenCalled();

      await request(app.getHttpServer()).get('/').expect(200).expect('Welcome to Veloura API Server!');
      const result = await request(app.getHttpServer()).post('/graphql').send({ query: '{ sayHello }' }).expect(200);
      expect(result.body.data).toEqual({ sayHello: 'GraphQl API Server' });
      // No alternative reachable MemberOutput type may bypass the centralized
      // field resolver; keep the current public GraphQL field contracts intact.
      const schema = app.get(GraphQLSchemaHost).schema;
      const member = schema.getType('Member') as GraphQLObjectType;
      expect(String(member.getFields().memberPhone.type)).toBe('String!');
      expect(String(member.getFields().memberAddress.type)).toBe('String');
      expect(schema.getType('MemberOutput')).toBeUndefined();
    } finally {
      await app?.close();
      network.mockRestore();
    }
  });
});
