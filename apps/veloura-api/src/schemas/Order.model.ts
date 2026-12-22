import mongoose, { Schema } from 'mongoose';
import { InventoryState, OrderStatus } from '../libs/enums/orders.enum';

const OrderSchema = new Schema(
	{
		orderTotal: {
			type: Number,
			required: true,
			min: 0,
		},

		orderDelivery: {
			type: Number,
			required: true,
			min: 0,
		},

		orderStatus: {
			type: String,
			enum: Object.values(OrderStatus),
			default: OrderStatus.PAUSE,
			trim: true,
		},

    // New lifecycle markers are internal. Missing state means legacy/no reservation.
    inventoryState: { type: String, enum: Object.values(InventoryState), default: InventoryState.NONE },
    requestFingerprint: { type: String },
    processedBy: { type: Schema.Types.ObjectId, ref: 'Member' },
    processedAt: { type: Date },
    completedBy: { type: Schema.Types.ObjectId, ref: 'Member' },
    completedAt: { type: Date },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'Member' },
    cancelledAt: { type: Date },

		memberId: {
			type: Schema.Types.ObjectId,
			ref: 'Member',
		},
	},
	{ timestamps: true, collection: 'orders' },
);

export default OrderSchema;
