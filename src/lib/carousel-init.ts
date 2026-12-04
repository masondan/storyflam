/**
 * Carousel initialization helper.
 * Wires up dot-navigation (active state tracking + click-to-scroll) for any
 * `.sf-carousel` blocks found within a container. The carousel markup itself
 * is static HTML (scroll-snap handles swipe/scroll natively with no JS), so
 * this only needs to run wherever rendered story content is displayed for
 * reading (Preview, Story Reader, Public Share). The editor does not need
 * this — carousels are static/inert there (tap-to-delete only).
 *
 * Mirrors the cleanup-function pattern used by `plyr-init.ts`.
 */

export function initCarouselsInContainer(container: HTMLElement): () => void {
	const wrappers = Array.from(container.querySelectorAll<HTMLElement>('.sf-carousel'))
	const cleanups: Array<() => void> = []

	wrappers.forEach((wrapper) => {
		const track = wrapper.querySelector<HTMLElement>('.sf-carousel-track')
		const slides = Array.from(wrapper.querySelectorAll<HTMLElement>('.sf-carousel-slide'))
		const dots = Array.from(wrapper.querySelectorAll<HTMLButtonElement>('.sf-carousel-dot'))
		const prevBtn = wrapper.querySelector<HTMLButtonElement>('.sf-carousel-prev')
		const nextBtn = wrapper.querySelector<HTMLButtonElement>('.sf-carousel-next')

		if (!track || slides.length === 0 || dots.length === 0) return

		let activeIndex = 0

		const setActive = (index: number) => {
			activeIndex = index
			dots.forEach((dot, i) => dot.classList.toggle('active', i === index))
		}

		const observer = new IntersectionObserver(
			(entries) => {
				entries.forEach((entry) => {
					if (entry.isIntersecting) {
						const index = slides.indexOf(entry.target as HTMLElement)
						if (index !== -1) setActive(index)
					}
				})
			},
			{ root: track, threshold: 0.6 }
		)
		slides.forEach((slide) => observer.observe(slide))

		const dotCleanups: Array<() => void> = []
		dots.forEach((dot, index) => {
			const handler = () => {
				slides[index]?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' })
			}
			dot.addEventListener('click', handler)
			dotCleanups.push(() => dot.removeEventListener('click', handler))
		})

		// Desktop-only chevron navigation (hidden on mobile via CSS; swipe/
		// scroll-snap handles touch devices). Clicking scrolls one slide at
		// a time and clamps at the first/last slide.
		if (prevBtn) {
			const handler = () => {
				const target = Math.max(0, activeIndex - 1)
				slides[target]?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' })
			}
			prevBtn.addEventListener('click', handler)
			dotCleanups.push(() => prevBtn.removeEventListener('click', handler))
		}
		if (nextBtn) {
			const handler = () => {
				const target = Math.min(slides.length - 1, activeIndex + 1)
				slides[target]?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' })
			}
			nextBtn.addEventListener('click', handler)
			dotCleanups.push(() => nextBtn.removeEventListener('click', handler))
		}

		setActive(0)

		cleanups.push(() => {
			observer.disconnect()
			dotCleanups.forEach((off) => off())
		})
	})

	return () => cleanups.forEach((fn) => fn())
}
