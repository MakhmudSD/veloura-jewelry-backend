import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { GqlContextType, GqlExecutionContext } from '@nestjs/graphql';
import { AuthService } from '../auth.service';
import { Member } from '../../../libs/dto/member/member';
import { Message } from '../../../libs/enums/common.enum';

const authentication = Symbol('veloura-request-authentication');
type AuthenticatedRequest = {
  headers?: { authorization?: unknown };
  user?: Member | null;
  [authentication]?: Promise<Member>;
};

export function requestFor(context: ExecutionContext): AuthenticatedRequest | undefined {
  if (context.getType<GqlContextType>() === 'graphql') {
    return GqlExecutionContext.create(context).getContext()?.req;
  }
  if (context.getType() === 'http') return context.switchToHttp().getRequest();
  return undefined;
}

export function bearerToken(header: unknown): string {
  const match = typeof header === 'string' && /^Bearer ([^\s]+)$/i.exec(header);
  if (!match) throw new UnauthorizedException(Message.NOT_AUTHENTICATED);
  return match[1];
}

// GraphQL may invoke several guards and resolvers in one request. Deduplicate current
// account lookup only within this server-owned request, never globally or across sessions.
export async function authenticateRequest(context: ExecutionContext, authService: AuthService): Promise<Member> {
  const request = requestFor(context);
  if (!request) throw new UnauthorizedException(Message.NOT_AUTHENTICATED);
  const isMutation = context.getType<GqlContextType>() === 'graphql'
    && GqlExecutionContext.create(context).getInfo()?.operation?.operation === 'mutation';
  const token = bearerToken(request.headers?.authorization);
  // Mutation fields run sequentially and can change account privileges. Never reuse
  // a previous authorization decision across distinct mutation fields.
  if (isMutation) request.user = await authService.verifyToken(token);
  else {
    request[authentication] ??= authService.verifyToken(token);
    request.user = await request[authentication];
  }
  if (!request.user) throw new UnauthorizedException(Message.NOT_AUTHENTICATED);
  return request.user;
}
