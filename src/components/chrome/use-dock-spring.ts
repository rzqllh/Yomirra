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

function isCalmMotion(reduced: boolean | null): boolean {
  if (reduced) return true
  if (typeof document !== "undefined" && document.documentElement.dataset.motion === "calm") {
    return true
  }
  return false
}

export function useDockSpring(path: string | null, compact: boolean) {
  const rail = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLSpanElement>(null)
  const reduced = useReducedMotion()
  const motion = useRef({
    x: 0,
    velocity: 0,
    width: 0,
    widthVel: 0,
    targetX: 0,
    targetWidth: 0,
    frame: 0,
  })
  const drag = useRef<{ id: number; start: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef(false)

  const aim = useCallback((link?: HTMLAnchorElement | null, overrideX?: number) => {
    const node = pill.current
    if (!node) return
    const spring = motion.current
    const calm = isCalmMotion(reduced)
    if (!link) {
      node.removeAttribute("data-visible")
      cancelAnimationFrame(spring.frame)
      spring.frame = 0
      return
    }

    const nextTargetX = overrideX ?? link.offsetLeft
    const nextTargetWidth = link.offsetWidth
    // The active link already animates its width when scrolling. A second
    // spring trails that transition and can cover the neighbouring icon.
    const resizing = !drag.current && spring.targetX === nextTargetX && spring.targetWidth !== nextTargetWidth
    const snap = calm || resizing || !node.hasAttribute("data-visible")
    spring.targetX = nextTargetX
    spring.targetWidth = nextTargetWidth
    node.dataset.visible = ""

    function paint() {
      const stretch = isCalmMotion(reduced) ? 0 : Math.min(Math.abs(spring.velocity) / 2600, 0.16)
      const widthPx = spring.targetWidth === 0 ? Math.max(0, spring.width) : Math.max(32, spring.width)
      node?.style.setProperty("--pill-x", spring.x + "px")
      node?.style.setProperty("--pill-width", widthPx + "px")
      node?.style.setProperty("--stretch", String(stretch))
    }

    if (snap) {
      cancelAnimationFrame(spring.frame)
      Object.assign(spring, {
        x: spring.targetX,
        velocity: 0,
        width: spring.targetWidth,
        widthVel: 0,
        frame: 0,
      })
      paint()
      return
    }

    if (spring.frame) return
    let last = performance.now()
    function tick(now: number) {
      if (isCalmMotion(reduced)) {
        Object.assign(spring, {
          x: spring.targetX,
          velocity: 0,
          width: spring.targetWidth,
          widthVel: 0,
          frame: 0,
        })
        paint()
        return
      }
      const elapsed = now - last
      last = now
      const nextPos = advanceSpring(spring.x, spring.velocity, spring.targetX, elapsed)
      const nextSize = advanceSpring(spring.width, spring.widthVel, spring.targetWidth, elapsed)
      spring.x = nextPos.x
      spring.velocity = nextPos.velocity
      spring.width = nextSize.x
      spring.widthVel = nextSize.velocity

      const settled =
        !drag.current &&
        Math.abs(spring.x - spring.targetX) < 0.08 &&
        Math.abs(spring.velocity) < 0.8 &&
        Math.abs(spring.width - spring.targetWidth) < 0.08 &&
        Math.abs(spring.widthVel) < 0.8

      if (settled) {
        Object.assign(spring, {
          x: spring.targetX,
          velocity: 0,
          width: spring.targetWidth,
          widthVel: 0,
          frame: 0,
        })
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
    if (dock && observer) {
      observer.observe(dock)
      // Switching tabs can move the label without changing the rail's width.
      const active = dock.querySelector('a[aria-current="page"]')
      if (active) observer.observe(active)
    }

    const motionObserver = typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          if (!drag.current) restore()
        })
    motionObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion"],
    })

    const abortDrag = () => {
      drag.current = null;
      restore();
    }
    const handleVisibilityChange = () => { if (document.hidden) abortDrag() }
    window.addEventListener("blur", abortDrag)
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      window.removeEventListener("blur", abortDrag)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      observer?.disconnect()
      motionObserver?.disconnect()
      cancelAnimationFrame(spring.frame)
      spring.frame = 0
    }
  }, [path, compact, restore])

  function track(clientX: number) {
    const calm = isCalmMotion(reduced)
    let closest: HTMLAnchorElement | undefined
    let distance = Infinity
    rail.current?.querySelectorAll("a").forEach(link => {
      const box = link.getBoundingClientRect()
      const dx = clientX - (box.left + box.width / 2)
      if (!calm && Math.abs(dx) < 68) {
        link.style.setProperty("--pull", ((dx / 68) * 4).toFixed(2) + "px")
      } else {
        link.style.removeProperty("--pull")
      }
      if (Math.abs(dx) < Math.abs(distance)) {
        closest = link
        distance = dx
      }
    })

    const railBox = rail.current?.getBoundingClientRect()
    let continuousX: number | undefined
    if (closest && railBox && railBox.width > 0 && closest.offsetWidth > 0) {
      const rawX = clientX - railBox.left - closest.offsetWidth / 2
      continuousX = Math.max(6, Math.min(railBox.width - closest.offsetWidth - 6, rawX))
    } else if (closest) {
      continuousX = closest.offsetLeft + (calm ? 0 : Math.max(-4, Math.min(4, distance * 0.16)))
    }

    aim(closest, continuousX)
    return closest
  }

  function cancel(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    restore()
  }

  return {
    rail,
    pill,
    suppressClickRef,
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
