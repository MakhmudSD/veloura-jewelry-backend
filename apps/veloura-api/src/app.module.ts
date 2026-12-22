import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver } from '@nestjs/apollo';
import { AppResolver } from './app.resolver';
import { ComponentsModule } from './components/components.module';
import { DatabaseModule } from './database/database.module';
import { formatGraphqlError } from './libs/format-graphql-error';
import { SocketModule } from './socket/socket.module';
import { GRAPHQL_BUDGET, graphqlRequestBudget } from './libs/graphql-request-budget';

@Module({
	imports: [
		ConfigModule.forRoot(),
		GraphQLModule.forRoot({
			driver: ApolloDriver,
			playground: process.env.NODE_ENV !== 'production',
			introspection: process.env.NODE_ENV !== 'production',
			uploads: false,
			autoSchemaFile: true,
			// Browser-origin gate protects legacy multipart clients; enable Apollo's
			// preflight rule after the companion frontend sends its required header.
			csrfPrevention: process.env.GRAPHQL_CSRF_PREFLIGHT === 'true',
			allowBatchedHttpRequests: false,
			parseOptions: { maxTokens: GRAPHQL_BUDGET.parsedTokens },
			validationRules: [graphqlRequestBudget],
			formatError: formatGraphqlError,
		}),
		ComponentsModule,
		DatabaseModule,
		SocketModule,
	],
	controllers: [AppController],
	providers: [AppService, AppResolver],
})
export class AppModule {}
