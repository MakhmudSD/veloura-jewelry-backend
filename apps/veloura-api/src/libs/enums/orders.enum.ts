import { registerEnumType } from "@nestjs/graphql";
import { CANCELLED } from "dns";

export enum OrderStatus {
  FINISH = "FINISH",
  PROCESS = "PROCESS",
  PAUSE = "PAUSE",
  DELETE = "DELETE",
  CANCEL = "CANCEL",
}

registerEnumType(OrderStatus, {
  name: 'OrderStatus',
});

// Read-only reservation state; no order input accepts this marker.
export enum InventoryState {
  NONE = 'NONE',
  RESERVED = 'RESERVED',
  CONSUMED = 'CONSUMED',
  RELEASED = 'RELEASED',
}

registerEnumType(InventoryState, { name: 'InventoryState' });
