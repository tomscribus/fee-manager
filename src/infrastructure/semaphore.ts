export class Semaphore {
  private queue: (() => void)[] = [];
  private running = 0;

  constructor(private readonly max: number) {}

  acquire(): Promise<void> {
    if (this.running < this.max) { this.running++; return Promise.resolve(); }
    return new Promise(resolve => this.queue.push(resolve));
  }

  release(): void {
    if (this.running <= 0) return;
    this.running--;
    const next = this.queue.shift();
    if (next) { this.running++; next(); }
  }
}
