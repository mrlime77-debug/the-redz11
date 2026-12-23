export type Role = "USER" | "ADMIN";

export type OrderStatus = "PENDING" | "PAID" | "FULFILLED" | "CANCELLED";

export interface ApiResponse<T> {
  data: T;
  error?: string;
}
