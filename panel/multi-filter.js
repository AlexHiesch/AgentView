'use strict'
class ViewMultiFilter {
  constructor(node, {label,values = [],options = [],allowAdd = false,onChange}) {
    this.node = node; this.label = label; this.values = new Set(values); this.options = new Map(options.map(o => [o.value,o.label])); this.onChange = onChange; this.allowAdd = allowAdd
    node.innerHTML = '<details class="multi-filter"><summary></summary><div class="multi-filter-pop"><input class="field" type="search" aria-label="Search ' + label + '" placeholder="Search ' + label.toLowerCase() + '"><div class="multi-filter-options"></div><button type="button" class="btn ghost multi-clear">Clear</button></div></details>'
    this.input = node.querySelector('input'); this.list = node.querySelector('.multi-filter-options')
    this.input.oninput = () => this.renderOptions()
    node.querySelector('.multi-clear').onclick = () => {this.values.clear();this.changed()}
    this.input.onkeydown = e => {if (e.key === 'Enter' && allowAdd && this.input.value.trim()) {e.preventDefault();const value = this.input.value.trim();this.options.set(value,value.replace(/^(status|name):/,'').replace(/^id:/,'#'));this.values.add(value);this.input.value='';this.changed()}}
    this.render()
  }
  selected() {return [...this.values]}
  set(values) {this.values = new Set(values || []);this.render()}
  add(options) {for (const o of options) this.options.set(o.value,o.label);this.render()}
  disable(value) {this.node.inert = value;this.node.classList.toggle('disabled',value);if(value)this.node.querySelector('details').open=false}
  changed() {this.render();this.onChange?.()}
  render() {
    const text = this.selected().map(v => this.options.get(v) || v.replace(/^(status|name):/,'').replace(/^id:/,'#')).join(', ')
    this.node.querySelector('summary').textContent = text || 'Any'
    this.node.querySelector('summary').setAttribute('aria-label',this.label + ': ' + (text || 'Any'))
    this.node.querySelector('summary').title = text || 'Any ' + this.label.toLowerCase()
    this.renderOptions()
  }
  renderOptions() {
    this.list.replaceChildren()
    const query = this.input.value.trim().toLowerCase()
    const options = new Map(this.options)
    for (const value of this.values) if (!options.has(value)) options.set(value,value.replace(/^(status|name):/,'').replace(/^id:/,'#'))
    for (const [value,text] of options) {
      if (query && !text.toLowerCase().includes(query) && !value.toLowerCase().includes(query)) continue
      const label = document.createElement('label'), box = document.createElement('input');box.type='checkbox';box.checked=this.values.has(value)
      box.onchange = () => {if(box.checked)this.values.add(value);else this.values.delete(value);this.changed()}
      label.append(box,document.createTextNode(text));this.list.append(label)
    }
    if (this.allowAdd && query && !options.has(this.input.value.trim())) {
      const add = document.createElement('button'); add.type='button';add.className='btn';add.textContent='Use ' + this.input.value.trim()
      add.onclick=()=>{const value=this.input.value.trim();this.options.set(value,value.replace(/^(status|name):/,'').replace(/^id:/,'#'));this.values.add(value);this.input.value='';this.changed()};this.list.append(add)
    }
  }
}
