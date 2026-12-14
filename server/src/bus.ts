import { EventEmitter } from 'node:events';
import type { StreamEvent } from '../../shared/types.js';

export class Bus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  emit(event: StreamEvent): void {
    this.emitter.emit('event', event);
  }

  on(listener: (event: StreamEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }

  listenerCount(): number {
    return this.emitter.listenerCount('event');
  }
}
