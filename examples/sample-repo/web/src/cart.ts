import { formatPrice } from "./price";

export class Cart {
  private items: number[] = [];

  add(cents: number): void {
    this.items.push(cents);
  }

  total(): string {
    return formatPrice(this.items.reduce((a, b) => a + b, 0));
  }
}
