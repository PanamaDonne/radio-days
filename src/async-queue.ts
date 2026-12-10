export class AsyncQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(value: T): boolean {
    if (this.closed) return false;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) waiter({ value, done: false });
    else this.items.push(value);
    return true;
  }

  pullReady(): T[] {
    return this.items.splice(0, this.items.length);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined as T, done: true });
  }

  next(): Promise<IteratorResult<T>> {
    const existing = this.items.shift();
    if (existing !== undefined) return Promise.resolve({ value: existing, done: false });
    if (this.closed) return Promise.resolve({ value: undefined as T, done: true });
    return new Promise((resolveNext) => {
      this.waiters.push(resolveNext);
    });
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      const result = await this.next();
      if (result.done === true) return;
      yield result.value;
    }
  }
}
