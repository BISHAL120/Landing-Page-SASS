import Image from "next/image"

/**
 * The brand marks.
 *
 * `bikry-logo-dark` is the white-lettering lockup for dark surfaces, and
 * `bikry-icon` is the monogram on its own for compact or collapsed ones.
 *
 * Both are sized by height with the width derived from the source art's aspect
 * ratio. Passing a hand-written width/height pair is how the mark gets silently
 * squashed — `next/image` cannot warn, because the optimizer is off
 * (`next.config.ts`) and both dimensions were supplied.
 */
const LOCKUP_ASPECT = 1800 / 576

export function BrandLogo({
  height,
  className,
  priority,
}: {
  height: number
  className?: string
  priority?: boolean
}) {
  return (
    <Image
      src="/logo/bikry-logo-dark.png"
      alt="Bikry"
      width={Math.round(height * LOCKUP_ASPECT)}
      height={height}
      priority={priority}
      className={className}
    />
  )
}

export function BrandIcon({
  size,
  className,
  priority,
}: {
  size: number
  className?: string
  priority?: boolean
}) {
  return (
    <Image
      src="/logo/bikry-icon.png"
      alt="Bikry"
      width={size}
      height={size}
      priority={priority}
      className={className}
    />
  )
}
