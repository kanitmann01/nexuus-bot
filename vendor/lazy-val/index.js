// Memoize even nullish results; only a successful call fills the slot.
class Lazy {
  #state

  constructor(creator) {
    this.#state = { ready: false, create: creator }
  }

  get hasValue() {
    return this.#state.ready
  }

  get value() {
    if (!this.#state.ready) {
      const value = this.#state.create()
      this.#state = { ready: true, value }
    }
    return this.#state.value
  }

  set value(value) {
    this.#state = { ready: true, value }
  }
}

exports.Lazy = Lazy
