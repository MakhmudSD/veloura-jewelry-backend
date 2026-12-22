import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { requestFor } from '../guards/request-auth';

export const AuthMember = createParamDecorator((data: string, context: ExecutionContext) => {
  const member = requestFor(context)?.user;
  return member ? (data ? member[data] : member) : null;
});
