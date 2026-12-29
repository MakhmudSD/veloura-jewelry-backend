import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { graphqlUploadExpress } from 'graphql-upload';
import * as express from 'express';
import * as path from 'path';
import { ValidationPipe } from '@nestjs/common';
import { LoggingInterceptor } from './libs/interceptor/Logging.interceptor';
import { WsAdapter } from '@nestjs/platform-ws';
import { createOriginPolicy, graphqlRequestGate } from './libs/api-origin-policy';
import { visitorRecordGate } from './components/visitor-activity/visitor-record-gate';

async function bootstrap() {
	const app = await NestFactory.create(AppModule);
	app.useGlobalPipes(new ValidationPipe());
	app.useGlobalInterceptors(new LoggingInterceptor());

	// Frontend concatenates API_URL + '/' + imagePath, and imagePath already starts
	// with '/', producing collapsed slashes (e.g. //img/products/x) that Express's
	// static/route matching treats as a different, unmatched path. Normalize before routing.
	app.use((req, _res, next) => {
		const [pathname, query] = req.url.split('?');
		req.url = pathname.replace(/\/{2,}/g, '/') + (query ? `?${query}` : '');
		next();
	});
	const allowsOrigin = createOriginPolicy(process.env);
	app.use('/graphql', graphqlRequestGate(allowsOrigin));
	app.use('/visitor-activity/record', visitorRecordGate);
	app.enableCors({
		origin: (origin, callback) => callback(null, allowsOrigin(origin)),
		credentials: false,
	});
	app.use('/graphql', graphqlUploadExpress({ maxFileSize: 15000000, maxFiles: 10, maxFieldSize: 65536 }));
	// Seed data references images as /img/products/<file>, but the files live in ./uploads.
	// Serve both paths from the same absolute directory so it resolves regardless of CWD.
	const uploadsDir = path.join(process.cwd(), 'uploads');
	app.use('/uploads', express.static(uploadsDir, { setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));
	app.use('/img/products', express.static(uploadsDir, { setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));

	app.useWebSocketAdapter(new WsAdapter(app));
	await app.listen(process.env.PORT_API ?? 3000);
}
bootstrap();
