// First-party replacement: upstream ships no licence text.
class Lazy {
  constructor(creator) {
    this._value = null
    this.creator = creator
  }

  get hasValue() {
    return this.creator == null
  }

  get value() {
    if (this.creator == null) return this._value
    const result = this.creator()
    this.value = result
    return result
  }

  set value(value) {
    this._value = value
    this.creator = null
  }
}

exports.Lazy = Lazy
