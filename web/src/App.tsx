import { AI_PAGE_CAPS } from "./aiAccess";
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from "react";
import { createBrowserRouter, Link, Route, RouterProvider, Routes, useLocation, useNavigate, useRouteError } from "react-router-dom";
import { Compass } from "lucide-react";
import { AuthProvider, useAuth } from "./auth";
import { ToastProvider, PageHead, Loading, NoAccess } from "./ui";
import { api } from "./api";
import { PageBoundary, PageProblem } from "./components/PageProblem";
import { reloadIfUpdated } from "./update";
import { isStart, pageToReturnTo, rememberPage } from "./lastPage";

// Every page is its own download, so the public careers and test pages (and the sign-in page)
// don't pull in the whole HR app on a phone. A page whose file is gone after a release loads the new version instead
// (it waits on the loading screen meanwhile).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function named<M extends Record<K, ComponentType<any>>, K extends string>(load: () => Promise<M>, name: K): LazyExoticComponent<M[K]> {
  return lazy(() =>
    load().then(
      (m) => ({ default: m[name] }),
      async (e: unknown) => {
        if (await reloadIfUpdated(e)) return new Promise<never>(() => {});
        throw e;
      },
    ),
  );
}

const Shell = named(() => import("./Shell"), "Shell");
const Login = named(() => import("./pages/Login"), "Login");
const ChangePassword = named(() => import("./pages/Login"), "ChangePassword");
const TestApp = named(() => import("./test/TestApp"), "TestApp");
const CareersList = named(() => import("./pages/Careers"), "CareersList");
const CareerApply = named(() => import("./pages/Careers"), "CareerApply");
const CareerUpload = named(() => import("./pages/Careers"), "CareerUpload");
const CareerDetails = named(() => import("./pages/careers/DetailsLink"), "CareerDetails");
const CareerInterview = named(() => import("./pages/careers/InterviewerLink"), "CareerInterview");
const Dashboard = named(() => import("./pages/Dashboard"), "Dashboard");
const Candidates = named(() => import("./pages/Candidates"), "Candidates");
const CandidateDetail = named(() => import("./pages/CandidateDetail"), "CandidateDetail");
const Tests = named(() => import("./pages/Tests"), "Tests");
const LiveTest = named(() => import("./pages/LiveTest"), "LiveTest");
const InterviewSheet = named(() => import("./pages/InterviewSheet"), "InterviewSheet");
const AttemptReview = named(() => import("./pages/AttemptReview"), "AttemptReview");
const QuestionBank = named(() => import("./pages/QuestionBank"), "QuestionBank");
const Interviews = named(() => import("./pages/Interviews"), "Interviews");
const InterviewRun = named(() => import("./pages/InterviewRun"), "InterviewRun");
const ScorecardEditor = named(() => import("./pages/ScorecardEditor"), "ScorecardEditor");
const Settings = named(() => import("./pages/Settings"), "Settings");
const Vacancies = named(() => import("./pages/Vacancies"), "Vacancies");
const VacancyEdit = named(() => import("./pages/Vacancies"), "VacancyEdit");
const HiringReport = named(() => import("./pages/HiringReport"), "HiringReport");
const Reminders = named(() => import("./pages/Reminders"), "Reminders");
const Employees = named(() => import("./pages/Employees"), "Employees");
const EmployeeDetail = named(() => import("./pages/EmployeeDetail"), "EmployeeDetail");
const Letters = named(() => import("./pages/Letters"), "Letters");
const Leave = named(() => import("./pages/Leave"), "Leave");
const Pay = named(() => import("./pages/Pay"), "Pay");
const Pipeline = named(() => import("./pages/Pipeline"), "Pipeline");
const AiFeatures = named(() => import("./pages/AiFeatures"), "AiFeatures");
const AssessmentTemplates = named(() => import("./pages/AssessmentTemplates"), "AssessmentTemplates");
const AssessmentTemplateEdit = named(() => import("./pages/AssessmentTemplates"), "AssessmentTemplateEdit");
const Contracts = named(() => import("./pages/Contracts"), "Contracts");
const ContractDetail = named(() => import("./pages/Contracts"), "ContractDetail");
const HrDocuments = named(() => import("./pages/hrdocs/HrDocuments"), "HrDocuments");
const Inbox = named(() => import("./pages/Inbox"), "Inbox");
const Templates = named(() => import("./pages/templates/Templates"), "Templates");
const TemplateEdit = named(() => import("./pages/templates/TemplateEdit"), "TemplateEdit");
const WordingEdit = named(() => import("./pages/templates/WordingEdit"), "WordingEdit");
const HrDocumentEdit = named(() => import("./pages/hrdocs/HrDocumentEdit"), "HrDocumentEdit");
const KnowledgeChecks = named(() => import("./pages/knowledge/Knowledge"), "KnowledgeChecks");
const AcademyPage = named(() => import("./pages/academy/Academy"), "AcademyPage");
const KnowledgeCheck = named(() => import("./pages/knowledge/Knowledge"), "KnowledgeCheck");
const GuideIndex = named(() => import("./pages/Guides"), "GuideIndex");
const GuidePage = named(() => import("./pages/Guides"), "GuidePage");

const FullPageLoading = () => (
  <div className="empty muted" style={{ paddingTop: 120 }}>
    Loading…
  </div>
);

function NotFound() {
  return (
    <div className="content">
      <PageHead title="Page not found" />
      <div className="card card-pad empty">
        <Compass size={34} />
        <h3>There's no page at this address</h3>
        <div style={{ height: 14 }} />
        <Link className="btn btn-primary" to="/">
          Go to the dashboard
        </Link>
      </div>
    </div>
  );
}

/** Pages a role can't use show why, instead of the page's buttons around a request that will be refused. */
function Need({ cap, children }: { cap: string[]; children: ReactNode }) {
  const { can } = useAuth();
  if (!cap.some((c) => can(c)))
    return (
      <div className="content">
        <div className="card card-pad">
          <NoAccess />
        </div>
      </div>
    );
  return <>{children}</>;
}

const RECRUIT = ["recruit", "assess", "interview"];

function Staff() {
  const { me, loading, can } = useAuth();
  const loc = useLocation();
  const navigate = useNavigate();
  // Signed in again after an inactivity sign-out, a closed browser or the installed app reopened: back to the page
  // they were on. A link to a particular page wins; so does signing out yourself (that forgets it).
  const myId = me && !me.must_change_password ? me.id : null;
  const cameBack = useRef<number | null>(null);
  useEffect(() => {
    if (myId === null) return void (cameBack.current = null);
    const here = loc.pathname + loc.search + loc.hash;
    if (cameBack.current !== myId) {
      cameBack.current = myId;
      const back = pageToReturnTo(myId);
      if (back && isStart(here) && back !== here) return void navigate(back, { replace: true });
    }
    rememberPage(myId, here);
  }, [myId, loc.pathname, loc.search, loc.hash, navigate]);
  const [counts, setCounts] = useState<{ toConfirm?: number; aiFailed?: number; reminders?: number; remindersUrgent?: boolean }>({});
  useEffect(() => {
    if (!me || !can("assess")) return;
    api
      .get<{ counts: { to_confirm: number; ai_failed: number } }>("/api/dashboard/badges")
      .then((d) => setCounts((c) => ({ ...c, toConfirm: d.counts.to_confirm, aiFailed: d.counts.ai_failed })))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, loc.pathname]);
  // the Reminders badge: what needs doing soon (the owner, 5 Nov 2026)
  useEffect(() => {
    if (!me || !(can("team") || can("pay"))) return;
    api
      .get<{ count: number; urgent: boolean }>("/api/reminders/count")
      .then((d) => setCounts((c) => ({ ...c, reminders: d.count, remindersUrgent: d.urgent })))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, loc.pathname]);

  if (loading) return <FullPageLoading />;
  if (!me)
    return (
      <Suspense fallback={<FullPageLoading />}>
        <Login />
      </Suspense>
    );
  if (me.must_change_password)
    return (
      <Suspense fallback={<FullPageLoading />}>
        <ChangePassword forced />
      </Suspense>
    );
  return (
    <Suspense fallback={<FullPageLoading />}>
      <Shell counts={counts}>
        <PageBoundary resetKey={loc.pathname}>
          <Suspense fallback={<Loading />}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/candidates" element={<Need cap={RECRUIT}><Candidates /></Need>} />
              <Route path="/candidates/:id" element={<Need cap={RECRUIT}><CandidateDetail /></Need>} />
              <Route path="/tests" element={<Need cap={["assess"]}><Tests /></Need>} />
              <Route path="/tests/:id" element={<Need cap={["assess"]}><AttemptReview /></Need>} />
              <Route path="/tests/:id/live" element={<Need cap={["assess"]}><LiveTest /></Need>} />
              <Route path="/tests/:id/interview-sheet" element={<Need cap={["assess", "interview"]}><InterviewSheet /></Need>} />
              <Route path="/questions" element={<Need cap={["assess"]}><QuestionBank /></Need>} />
              <Route path="/interviews" element={<Need cap={["interview"]}><Interviews /></Need>} />
              <Route path="/interviews/:id" element={<Need cap={["interview"]}><InterviewRun /></Need>} />
              <Route path="/scorecards/:id" element={<Need cap={["interview"]}><ScorecardEditor /></Need>} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/vacancies" element={<Need cap={["recruit"]}><Vacancies /></Need>} />
              <Route path="/vacancies/:id" element={<Need cap={["recruit"]}><VacancyEdit /></Need>} />
              <Route path="/reports/hiring" element={<Need cap={["recruit"]}><HiringReport /></Need>} />
              <Route path="/reminders" element={<Need cap={["team", "pay"]}><Reminders /></Need>} />
              <Route path="/team" element={<Need cap={["team"]}><Employees /></Need>} />
              <Route path="/team/:id" element={<Need cap={["team"]}><EmployeeDetail /></Need>} />
              <Route path="/letters" element={<Need cap={["team"]}><Letters /></Need>} />
              <Route path="/leave" element={<Need cap={["team"]}><Leave /></Need>} />
              <Route path="/pay" element={<Need cap={["pay"]}><Pay /></Need>} />
              <Route path="/pipeline" element={<Need cap={RECRUIT}><Pipeline /></Need>} />
              <Route path="/ai" element={<Need cap={AI_PAGE_CAPS}><AiFeatures /></Need>} />
              <Route path="/assessments/templates" element={<Need cap={["assess"]}><AssessmentTemplates /></Need>} />
              <Route path="/assessments/templates/:id" element={<Need cap={["assess"]}><AssessmentTemplateEdit /></Need>} />
              <Route path="/contracts" element={<Need cap={["team"]}><Contracts /></Need>} />
              <Route path="/contracts/:id" element={<Need cap={["team"]}><ContractDetail /></Need>} />
              <Route path="/hr-documents" element={<Need cap={["team"]}><HrDocuments /></Need>} />
              <Route path="/inbox" element={<Need cap={["team"]}><Inbox /></Need>} />
              <Route path="/templates" element={<Need cap={["team"]}><Templates /></Need>} />
              <Route path="/templates/word/:key" element={<Need cap={["team"]}><TemplateEdit /></Need>} />
              <Route path="/templates/form/:kind" element={<Need cap={["team"]}><WordingEdit /></Need>} />
              <Route path="/hr-documents/:id" element={<Need cap={["team"]}><HrDocumentEdit /></Need>} />
              <Route path="/knowledge" element={<Need cap={["team"]}><KnowledgeChecks /></Need>} />
              <Route path="/academy" element={<Need cap={["academy"]}><AcademyPage /></Need>} />
              <Route path="/knowledge/:id" element={<Need cap={["team"]}><KnowledgeCheck /></Need>} />
              <Route path="/help" element={<GuideIndex />} />
              <Route path="/help/:id" element={<GuidePage />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </PageBoundary>
      </Shell>
    </Suspense>
  );
}

const lazyPage = (el: ReactNode) => <Suspense fallback={<FullPageLoading />}>{el}</Suspense>;

function RouteProblem() {
  return <PageProblem error={useRouteError()} full />;
}

// A data router, so pages can ask before leaving with unsaved changes (useBlocker).
const router = createBrowserRouter([
  { path: "/test/*", element: lazyPage(<TestApp />), errorElement: <RouteProblem /> },
  { path: "/careers", element: lazyPage(<CareersList />), errorElement: <RouteProblem /> },
  { path: "/careers/upload/:token", element: lazyPage(<CareerUpload />), errorElement: <RouteProblem /> },
  { path: "/careers/details/:token", element: lazyPage(<CareerDetails />), errorElement: <RouteProblem /> },
  { path: "/careers/interview/:token", element: lazyPage(<CareerInterview />), errorElement: <RouteProblem /> },
  { path: "/careers/:slug", element: lazyPage(<CareerApply />), errorElement: <RouteProblem /> },
  {
    path: "/*",
    errorElement: <RouteProblem />,
    element: (
      <AuthProvider>
        <Staff />
      </AuthProvider>
    ),
  },
]);

export function App() {
  return (
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>
  );
}
