const target = 7
const state = { brightness: 0, turns: 0, status: 'playing' }
const main = document.querySelector('main')
const gauge = document.querySelector('#gauge')
const two = document.querySelector('#two')
const three = document.querySelector('#three')
const reset = document.querySelector('#reset')
for (let i = 0; i < target; i++) gauge.append(document.createElement('i'))

function render() {
  const { brightness, status } = state
  main.dataset.geState = JSON.stringify(state)
  document.body.dataset.status = status
  document.querySelector('#level').textContent = brightness
  document.querySelector('#result').textContent =
    status === 'won'
      ? '信标已点亮，航道安全。'
      : status === 'lost'
        ? '亮度过载，试试另一条路线。'
        : brightness
          ? '还差 ' + (target - brightness) + ' 格。'
          : '超过目标就会过载。'
  two.disabled = three.disabled = status !== 'playing'
  for (const [i, part] of Array.from(gauge.children).entries()) part.classList.toggle('lit', i < brightness)
  document.querySelector('#light').style.opacity = status === 'lost' ? 0 : brightness / target
}

function adjust(delta) {
  if (state.status !== 'playing') return
  state.brightness += delta
  state.turns++
  if (state.brightness >= target) state.status = state.brightness === target ? 'won' : 'lost'
  render()
}
two.onclick = () => adjust(2)
three.onclick = () => adjust(3)
reset.onclick = () => {
  Object.assign(state, { brightness: 0, turns: 0, status: 'playing' })
  render()
}
render()
