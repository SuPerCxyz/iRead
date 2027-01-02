import { useQuery } from "@tanstack/react-query"
import { apiGet } from "@/lib/api"
interface Book {
  id: string
  title: string
  format: string
  work: string
  preferred: boolean
}
interface Plan {
  book: string
  title: string
  minutes: number
  seconds: number
  end: string
}
interface Review {
  id: number
  book: string
  title: string
  quote: string
  note: string
}
interface Hub {
  books: Book[]
  plans: Plan[]
  reviews: Review[]
}
export const path = "/api/v1/hub"
export function useHub(catalog = true) {
  return useQuery({
    queryKey: ["hub", catalog],
    queryFn: () => apiGet<Hub>(path + (catalog ? "?catalog=1" : "")),
    gcTime: 0,
    refetchInterval: catalog ? false : 60000,
  })
}
