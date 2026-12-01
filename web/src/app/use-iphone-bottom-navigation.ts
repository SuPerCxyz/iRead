import { useSidebar } from "@/components/ui/sidebar"
import { useInstalledIPhonePwa } from "@/pwa/install-mode"

export function useIPhoneBottomNavigation(): boolean {
  const { isMobile } = useSidebar()
  const installedOnIPhone = useInstalledIPhonePwa()
  return isMobile && installedOnIPhone
}
