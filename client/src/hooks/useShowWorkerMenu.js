import { useAuth } from "./useAuth";
import { hasKnownLogin } from "../utils/roles";

// Which menu a public page shows. Until Privy has answered, go by whether someone was logged in
// here last time, so a worker who refreshes doesn't see the visitor menu first.
export const useShowWorkerMenu = () => {
  const { user, isLoading } = useAuth();
  return isLoading ? hasKnownLogin() : !!user;
};
