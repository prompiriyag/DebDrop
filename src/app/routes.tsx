import { createBrowserRouter } from "react-router-dom";
import Home from "../pages/Home";

export const router = createBrowserRouter([
  { path: "/", element: <Home /> },
  // The room screen carries Firebase and the QR encoder, so it loads only when needed.
  { path: "/room/:roomId", lazy: async () => ({ Component: (await import("../pages/Room")).default }) },
]);
