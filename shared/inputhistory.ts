export class InputHistory {
  private pos = -1;
  private draft = '';

  constructor(
    public entries: string[] = [],
    private readonly max = 100,
  ) {}

  get browsing(): boolean {
    return this.pos >= 0;
  }

  push(text: string): void {
    const value = text.trim();
    this.reset();
    if (!value || this.entries.at(-1) === value) return;
    this.entries.push(value);
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
  }

  prev(current: string): string | null {
    if (!this.entries.length) return null;
    if (this.pos < 0) {
      this.draft = current;
      this.pos = this.entries.length - 1;
    } else if (this.pos > 0) {
      this.pos--;
    } else {
      return null;
    }
    return this.entries[this.pos];
  }

  next(): string | null {
    if (this.pos < 0) return null;
    if (this.pos < this.entries.length - 1) return this.entries[++this.pos];
    this.pos = -1;
    return this.draft;
  }

  reset(): void {
    this.pos = -1;
    this.draft = '';
  }
}
