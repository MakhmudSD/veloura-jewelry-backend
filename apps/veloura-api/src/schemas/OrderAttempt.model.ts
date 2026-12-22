import { Schema } from 'mongoose';
import { OrderAttemptRecord, OrderAttemptStatus } from '../libs/dto/orders/order-attempt';

// Full hash of authenticated buyer + UUID; no raw UUID, buyer data or cart.
// No TTL: removing an abandoned key would allow a delayed submission.
export default new Schema<OrderAttemptRecord>({
  _id: {type:String,required:true},
  status: {type:String,required:true,enum:Object.values(OrderAttemptStatus)},
}, {collection:'orderAttempts',versionKey:false});
