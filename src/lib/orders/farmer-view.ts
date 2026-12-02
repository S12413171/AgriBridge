import type { Order } from '@/types/orders'

export function projectFarmerOrders(
  orders: Order[],
  farmerId: string,
  statusCapabilities: Map<string, boolean>,
): Order[] {
  return orders.map((order) => {
    const items = order.items.filter((item) => item.farmer_id === farmerId)
    const allocatedTotal = items.reduce((total, item) => total + item.subtotal, 0)
    return {
      ...order,
      items,
      lifecycle_history: order.lifecycle_history?.filter((event) => event.farmer_id === farmerId),
      total_amount: allocatedTotal,
      allocated_total: allocatedTotal,
      logistics_cost: 0,
      logistics_savings: 0,
      intermediary_savings: null,
      can_update_status: Boolean(statusCapabilities.get(order.id)),
    }
  }).filter((order) => order.items.length > 0)
}
