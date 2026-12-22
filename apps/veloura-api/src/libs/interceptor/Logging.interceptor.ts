import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { GqlContextType, GqlExecutionContext } from '@nestjs/graphql';
import { Observable } from 'rxjs';
import { finalize } from 'rxjs/operators';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger();

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType<GqlContextType>() !== 'graphql') return next.handle();
    const recordTime = Date.now();
    const field = GqlExecutionContext.create(context).getInfo()?.fieldName ?? 'unknown';
    // Log only schema-defined field names and timings, never body, result, JWT or variables.
    return next.handle().pipe(finalize(() => this.logger.log(`${field} - ${Date.now() - recordTime}ms`, 'GRAPHQL')));
  }
}
