import { useCallback, useLayoutEffect, useRef, type PointerEvent } from "react"
import { useReducedMotion } from "motion/react"

// Integrate in small steps so both 60 Hz and 120 Hz screens get the same damping.
export function advanceSpring(x: number, velocity: number, target: number, elapsed: number) {
  const steps = Math.max(1, Math.ceil(Math.min(elapsed, 48) / 8))
  const dt = Math.max(0, Math.min(elapsed, 48)) / (1000 * steps)
  for (let i = 0; i < steps; i++) {
    velocity += ((target - x) * 520 - velocity * 37) * dt
    x += velocity * dt
  }
  return { x, velocity }
}

export function useDockSpring(path: string | null, compact: boolean) {
  const rail = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion()
  const motion = useRef({ x: 0, velocity: 0, target: 0, frame: 0 })
  const drag = useRef<{ id: number; start: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef(false)

  const aim = useCallback((link?: HTMLAnchorElement | null, pull = 0) => {
    const node = pill.current
    if (!node) return
    const spring = motion.current
    const snap = reduced || !node.hasAttribute("data-visible")
    if (!link) {
      node.removeAttribute("data-visible")
      cancelAnimationFrame(spring.frame)
      spring.frame = 0
      return
    }

    spring.target = link.offsetLeft + pull
    node.style.setProperty("--pill-width", link.offsetWidth + "px")
    node.dataset.visible = ""
    function paint() {
      const stretch = Math.min(Math.abs(spring.velocity) / 6500, 0.09)
      node?.style.setProperty("--pill-x", spring.x + "px")
      node?.style.setProperty("--stretch", String(stretch))
    }
    if (snap) {
      cancelAnimationFrame(spring.frame)
      Object.assign(spring, { x: spring.target, frame: 0, velocity: 0 })
      paint()
      return
    }
    if (spring.frame) return
    let last = performance.now()
    function tick(now: number) {
      Object.assign(spring, advanceSpring(spring.x, spring.velocity, spring.target, now - last))
      last = now
      if (Math.abs(spring.x - spring.target) < 0.1 && Math.abs(spring.velocity) < 1) {
        Object.assign(spring, { x: spring.target, velocity: 0, frame: 0 })
      } else {
        spring.frame = requestAnimationFrame(tick)
      }
      paint()
    }
    spring.frame = requestAnimationFrame(tick)
  }, [reduced])

  const restore = useCallback(() => {
    const dock = rail.current
    dock?.querySelectorAll("a").forEach(link => link.style.removeProperty("--pull"))
    aim(dock?.querySelector<HTMLAnchorElement>('a[aria-current="page"]'))
  }, [aim])

  useLayoutEffect(() => {
    const dock = rail.current
    const spring = motion.current
    drag.current = null
    restore()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (!drag.current) restore()
    })
    if (dock) observer?.observe(dock)
    return () => {
      observer?.disconnect()
      cancelAnimationFrame(spring.frame)
      spring.frame = 0
    }
  }, [path, compact, restore])

  function track(clientX: number) {
    let closest: HTMLAnchorElement | undefined
    let distance = Infinity
    rail.current?.querySelectorAll("a").forEach(link => {
      const box = link.getBoundingClientRect()
      const dx = clientX - box.left - box.width / 2
      if (!reduced) link.style.setProperty("--pull", (dx * Math.exp(-Math.abs(dx) / 35) * 0.32) + "px")
      if (Math.abs(dx) < Math.abs(distance)) {
        closest = link
        distance = dx
      }
    })
    aim(closest, reduced ? 0 : Math.max(-4, Math.min(4, distance * 0.16)))
    return closest
  }

  function cancel(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    restore()
  }

  return {
    rail, pill, suppressClickRef,
    handlers: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (drag.current || !event.isPrimary || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        suppressClickRef.current = false
        if (compact) return
        const target = (event.target as Element).closest("a") ?? event.currentTarget
        target.setPointerCapture?.(event.pointerId)
        drag.current = { id: event.pointerId, start: event.clientX, moved: false }
        track(event.clientX)
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const press = drag.current
        if (!press || press.id !== event.pointerId) return
        if (Math.abs(event.clientX - press.start) > 6) press.moved = true
        track(event.clientX)
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const press = drag.current
        if (!press || press.id !== event.pointerId) return
        const box = event.currentTarget.getBoundingClientRect()
        const outside = event.clientY < box.top - 24 || event.clientY > box.bottom + 24
        const link = press.moved && !outside ? track(event.clientX) : null
        suppressClickRef.current = false
        cancel(event)
        // Use the same Link and navigation-intent path as keyboard activation.
        link?.click()
        suppressClickRef.current = press.moved || outside
      },
    },
  }
}
