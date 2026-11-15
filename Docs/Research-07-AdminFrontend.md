# Research 07: frontend for asset administration and AI capture

Date accessed: 2026-11-14. Status: recommendation from official documentation and the current project boundary; no frontend dependency resolution, viewer, screenshot, or browser test has been executed.

## Recommendation and fit

Use React with TypeScript and Vite for a browser admin panel backed by the Rust server. This is an architectural recommendation: the main needs are a searchable library, editable metadata, review queues, and an interactive asset viewer, with Rust owning durable state and HTTP contracts.

React generally recommends frameworks for new apps, but explicitly documents starting with a build tool when application constraints warrant owning those choices. Its guide includes a Vite React/TypeScript template. A local panel with an existing Rust backend is a reasonable instance of that trade-off; routing, data loading, and errors still need deliberate implementation. Sources: [React app choices](https://react.dev/learn/creating-a-react-app), [React with a build tool](https://react.dev/learn/build-a-react-app-from-scratch).

Vite builds deployable static output, normally `dist/`. Proposal: Rust serves that output and the API under one loopback origin. A Node frontend server is unnecessary for the deployed static panel; development still uses Node tooling. The capture worker described below has separate runtime requirements. Source: [Vite static deployment](https://vite.dev/guide/static-deploy.html).

## Suggested components

| Layer | Choice | Intended use |
|---|---|---|
| UI | React + TypeScript | Asset library, forms, review state, viewer composition |
| Build | Vite | Development and a static production bundle |
| Controls | shadcn/ui | Tables, dialogs, forms, panels; adapt components to the product |
| Server state | TanStack Query | Library reads, mutation state, invalidation after review/addition |
| 3D viewer | Three.js + React Three Fiber | Model inspection and a reusable capture scene |
| Automated capture | Local Playwright browser worker | Capture the viewer after explicit scene readiness |

shadcn/ui documents Vite installation. TanStack Query documents server-state fetching, caching, updating, and synchronization. These features fit this application but do not replace server validation, authorization, or conflict handling. Sources: [shadcn/ui with Vite](https://ui.shadcn.com/docs/installation/vite), [TanStack Query overview](https://tanstack.com/query/latest/docs/framework/react/overview).

React Three Fiber is a React renderer for Three.js, making it suitable for sharing the asset scene across interactive and capture views. Match supported React/Fiber major versions during implementation; the docs identify specific version pairings. Source: [React Three Fiber introduction](https://r3f.docs.pmnd.rs/getting-started/introduction).

Three.js has explicit OBJ and FBX loaders. Their existence does not guarantee compatibility with every file or Unity material. FBX loader documentation states format/version limitations; OBJ material support involves a separate material loader. Start with controlled OBJ/FBX fixtures and clearly label missing materials or unavailable previews. Preserve Unity's existing dependency-aware import blocking independently of browser preview support. Sources: [OBJLoader](https://threejs.org/docs/pages/OBJLoader.html), [FBXLoader](https://threejs.org/docs/pages/FBXLoader.html).

Playwright supports screenshots of a page or selected element. This supports a capture worker focused on the viewer canvas rather than the whole admin interface. Asset load completion, camera framing, render readiness, resource limits, and GPU/browser variability remain application responsibilities; no pixel-identical cross-device rendering is claimed. Source: [Playwright screenshots](https://playwright.dev/docs/screenshots).

## Workflow implications

The AI should use a provider-neutral HTTP API: find an asset, request captures, read the resulting images, and submit suggestions tied to the asset/capture revision. The human reviews them before publication, as confirmed by the user. The capture API does not itself require any AI vendor integration or credentials in the browser. Runtime connections are not possible until the server/agent interface exists.

Multiple model views provide more evidence than a single camera angle. Image assets can use a bounded image view; audio needs a separate listening/analysis design. Visual tags are suggestions and cannot establish license, attribution, actual physical dimensions, or hidden companion-file requirements.

Other frontend frameworks could implement the panel. React is preferred here for the direct React Three Fiber integration and shared viewer composition. This is a design judgment, not a measured performance comparison. Keep the framework selection reversible by putting persistence, review rules, and catalog export in Rust APIs.

The [capability map](../CAPABILITY-MAP.md) records module ownership and review status; module specs and runtime checks are still pending.
