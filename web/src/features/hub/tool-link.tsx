import { Link, useLocation, type LinkProps } from "react-router-dom"

export function ToolLink(props: LinkProps) {
  const { pathname, search } = useLocation()
  return <Link state={{ from: pathname + search, scrollY: 0 }} {...props} />
}
