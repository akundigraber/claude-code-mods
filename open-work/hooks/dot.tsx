import type { ClientModule } from 'claude-code'

// The dot of a worktree a session works on right now: it blinks on the surface's own clock, so the pane is not
// redrawn for it. `on` is the half of the blink being shown.
const Dot: ClientModule<{ color: string }, { on: boolean }> = (props, surface) => {
  const { Text } = surface.elements
  if (surface.state === undefined) {
    surface.setState({ on: true })
    surface.every(600, () => surface.setState({ on: !(surface.state?.on ?? true) }))
  }

  return <Text color={props.color}>{surface.state?.on === false ? '○' : '●'}</Text>
}

export default Dot
