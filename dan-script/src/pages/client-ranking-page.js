import { AuthorizationUIModule } from "../auth/authorization-ui.js";
import { clientRankings } from "../clients/client-ranking.js";

const clientRankingsPage = (() => {
  let bound = false;

  function init() {
    if (bound) {
      return;
    }

    bound = true;

    const isAdmin = AuthorizationUIModule.canAccessRequirement({
      role: "admin",
    });

    if (isAdmin) {
      clientRankings.renderAdminRankings();
    } else {
      clientRankings.init();
    }
  }

  function destroy() {
    if (!bound) {
      return;
    }

    bound = false;

    clientRankings.destroy?.();
  }

  return {
    init,
    destroy,
  };
})();

export { clientRankingsPage };
