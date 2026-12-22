import { Field, ObjectType, registerEnumType } from '@nestjs/graphql';
import { Order } from './order';

export enum OrderAttemptStatus {
  ABANDONED = 'ABANDONED',
  COMMITTED = 'COMMITTED',
}
registerEnumType(OrderAttemptStatus, {name:'OrderAttemptStatus'});

@ObjectType()
export class OrderAttemptResolution {
  @Field(() => OrderAttemptStatus)
  status: OrderAttemptStatus;

  @Field(() => Order, {nullable:true})
  order?: Order;
}

export type OrderAttemptRecord = { _id: string; status: OrderAttemptStatus };
