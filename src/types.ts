import type { AlterEgoPersonaId } from './services/alterEgoPersona';

export interface TaskTemplate {
  id: string;
  name: string;
  placeholder: string;
  hint: string;
}

export interface WorkspaceCategory {
  id: string;
  name: string;
  icon: string;
  description: string;
  color: string;
  bgColor: string;
  borderColor: string;
  accentColor: string;
  templates: TaskTemplate[];
}

export interface Settings {
  autoRoute: boolean;
  selectedAgents: string[]; // List of active agent IDs, e.g. ['gemini', 'openai']
  language: "ja" | "en";
  developerMode?: boolean;
  uiMode?: "normal" | "developer" | "business" | "family";
  selectedTheme?: "dark" | "light" | "system" | "oled" | "retro"; // Theme settings (Dark, Light, System, OLED, Retro)
  designTheme?: "minimal" | "luxury" | "glass";
  personalizationEnabled?: boolean; // Personalization Stage 1 master toggle (§7.4): when false, memory extraction and reflection both stop
  alterEgoEnabled?: boolean; // Alter-ego mode 【ノリ】 (2026-11-27): when true, the chat persona switches to the owner's alter ego. Defaults OFF — the opposite default of personalization, because the owner turns this on deliberately.
  useCurrentLocationEnabled?: boolean; // Current location (2026-11-29): when true, a request that presumes the current location (nearby places, local weather, directions from here) may acquire the device position at that moment. Defaults OFF — the owner turns this on deliberately. The position is fetched only when used and is never stored.
  alterEgoPersona?: AlterEgoPersonaId; // Selected alter-ego persona (2026-11-29): which character core the alter ego speaks with while the mode is on. Defaults to the owner-specified persona ('calm-capable') when unset.
  maxCostCap?: number; // Cost settings (Max cost cap per mission in USD)
  retryCount?: number; // Error Recovery: Retry count
  timeoutSeconds?: number; // Error Recovery: Timeout in seconds
}

export interface AIAgentConfig {
  id: string;
  name: string;
  description: string;
  icon: string;
  status: "active" | "planned";
  provider: string;
}

// --- Mission Control Complete 2035 Specifications ---

export interface MissionDetail {
  id: string; // Mission ID (一意ID)
  name: string; // Mission Name (目的名称)
  goal: string; // Mission Goal (最終ゴール)
  purpose: string; // 真の目的
  conditions: string[]; // Success Definition (成功条件)
  priority: "HIGH" | "MEDIUM" | "LOW"; // Priority (重要度)
  deadline: string; // Deadline (期限)
  estimatedTime: string; // Estimated Time (予想時間)
  difficulty: "HARD" | "MEDIUM" | "EASY"; // Difficulty (難易度)
  requiredAI: string[]; // Required AI (利用AI)
  requiredAgents: string[]; // Required Agents (必要Agent)
  knowledgeSources: string[]; // Knowledge Sources (必要知識)
  requiredFiles: string[]; // Required Files (必要ファイル)
  expectedOutput: string; // Expected Output (成果物)
  outputFormat: "PDF" | "PPT" | "WEB" | "APP" | "VIDEO" | "IMAGE" | "DOCUMENT"; // Output Format (成果物形式)
  qualityThreshold: string; // Quality Threshold (品質基準)
  truthScore: number | string; // Truth Score (真実性)
  confidenceScore: number | string; // Confidence Score (信頼度)
  roiPrediction: string; // ROI Prediction (期待利益)
  risk: string; //想定リスク
  workflow: string[]; // Workflow (自動生成)
  status: "Planning" | "Running" | "Review" | "Completed"; // Status (ステータス)
  learning: string; // Learning (Knowledge DNAへ保存)
  freshness?: string;
  reliability?: string;
}

export interface AIMeetingMember {
  aiName: string;
  role: string;
  opinion: string;
  subAgents?: string[];
  status?: string;
}

export interface TruthEngineData {
  officialConfirmation: string;
  citationRate: number; // 0-100
  aiAgreementRate: number; // 0-100
  hallucinationCheck: string;
}

export interface QualityEngineData {
  accuracy: number; // 0-100
  confidence: number; // 0-100
  reliability: number; // 0-100
  freshness: number; // 0-100
  coverage: number; // 0-100
  reasoningDepth: number; // 0-100
}

export interface ComparisonTableRow {
  item: string;
  ourPlan: string;
  competitors: string;
}

export interface TimelinePhase {
  phase: string;
  actions: string[];
  duration: string;
}

export interface NetworkNode {
  id: string;
  label: string;
  type: string;
  connections: string[];
}

export interface ResultVisuals {
  title: string;
  subtitle: string;
  executiveSummary: string;
  comparisonTable: ComparisonTableRow[];
  timeline: TimelinePhase[];
  networkNodes: NetworkNode[];
  visualizationChart: {
    title: string;
    data: { name: string; value: number }[];
  };
}

export interface SuccessPredictionData {
  successRate: number; // 0-100
  roi: string;
  risks: string[];
  improvements: string[];
}

export interface FutureRecommendation {
  title: string;
  description: string;
  priority: "HIGH" | "MEDIUM" | "LOW";
}

export interface OutcomeObject {
  outcomeId: string;          // Outcome ID
  missionId: string;          // Mission ID
  expectedOutcome: string;    // 期待成果
  actualOutcome: string;      // 実際成果
  gap: string;                // 差分
  roi: string;                // 利益
  timeSaved: string;          // 削減時間
  qualityScore: number;       // 品質 (0-100)
  confidence: number;         // 信頼度 (0-100)
  evidence: string;           // 証拠
  userSatisfaction: number;   // 満足度 (0-100)
  businessImpact: string;     // 事業への影響
  learningScore: number;      // 学習価値 (0-100)
  dnaUpdate: string;          // Knowledge DNA更新
}

export interface EvidenceSource {
  title: string;
  url: string;
  type: "official" | "paper" | "news" | "primary" | "secondary" | "user" | "internal" | string;
  reliabilityScore: number; // 0-100
  lastUpdated: string; // ISO date
  fetchedAt: string; // ISO date/time of when the evidence was fetched
  quote?: string; // 引用箇所 (exact cited text snippet)
}

export interface VerificationResult {
  claim: string;
  category: "fact" | "estimate" | "opinion";
  status: "Verified" | "Partially Verified" | "Needs Review" | "Unverified";
  confidenceScore: number; // 0-100
  sources: EvidenceSource[];
  aiAgreementRate: number; // 0-100
  recalculatedValue?: string; // For math/numbers
  reasoning: string;
}

export interface EvidenceEngineData {
  overallVerificationStatus: "Verified" | "Partially Verified" | "Needs Review" | "Unverified";
  averageAgreementRate: number;
  verifications: VerificationResult[];
}

export interface PredictiveEvent {
  id: string;
  timestamp: string; // Expected time
  title: string;
  description: string;
  probability: number; // 0-100
  recommendedAction?: string;
  contextSources: string[]; // Links to Knowledge/Memory graph nodes
}

export interface PredictiveTimelineData {
  events: PredictiveEvent[];
  horizon: string; // e.g. "Next 30 Days"
}

export interface ProactiveSuggestion {
  id: string;
  triggerEvent: string; // what triggered this suggestion
  suggestion: string;
  confidence: number;
  actionType: "Automation" | "Notification" | "Pre-computation";
  isExecuted: boolean;
}

export interface AutomatedWorkflow {
  workflowId: string;
  triggerMissionId: string;
  steps: {
    stepId: string;
    action: string;
    status: "Pending" | "Running" | "Success" | "Failed";
    result?: string;
  }[];
  isComplete: boolean;
}

export interface AnalysisResult {
  // 1. Header & Metadata
  successScore: number;
  aiStatus: string;

  // 2. Mission
  mission: MissionDetail;

  // 3. AI Thinking
  thinkingLogs: string[];

  // 4. Research
  research: {
    sources: string[];
    progressLogs: string[];
  };

  // 5. AI Meeting
  aiMeeting: AIMeetingMember[];

  // 6. Truth Engine
  truthEngine: TruthEngineData;

  // 7. Quality Engine
  qualityEngine: QualityEngineData;

  // 8. Result
  result: ResultVisuals;

  // 9. Success Prediction
  successPrediction: SuccessPredictionData;

  // 11. Future Recommendations
  futureRecommendations: FutureRecommendation[];

  // 12. Outcome Intelligence Engine (Build 005)
  outcome?: OutcomeObject;

  // 13. Intelligence Memory Network (Build 006)
  imn?: IntelligenceMemoryNetwork;

  // 14. Intelligence Personality Framework (Build 007)
  ipf?: IntelligencePersonalityFramework;

  // 15. ORIGIN Constitution (Build 008)
  constitution?: OriginConstitution;

  // 16. ORIGIN Quality Bible (Build 009)
  qualityBible?: OriginQualityBible;

  // 17. ORIGIN Thinking Bible (Build 010)
  thinkingBible?: OriginThinkingBible;

  // 18. ORIGIN Experience Bible (Build 011)
  experienceBible?: OriginExperienceBible;

  // 19. ORIGIN Design System (Build 012)
  designSystem?: OriginDesignSystem;

  // 20. ORIGIN Proactive Intelligence Engine (PIE)
  proactiveIntelligenceEngine?: OriginProactiveIntelligenceEngine;

  // 21. ORIGIN Blueprint 001 (Home Screen Specification)
  originBlueprint?: OriginBlueprint;

  // 22. ORIGIN Core Specification (Version 1.0)
  originCoreSpecification?: OriginCoreSpecification;

  // 23. ORIGIN System Architecture Bible (Version 1.0)
  originSystemArchitectureBible?: OriginSystemArchitectureBible;

  // 24. ORIGIN Mission Engine Specification (Document 001)
  originMissionEngineSpec?: OriginMissionEngineSpec;

  // 25. ORIGIN Kernel Specification (Version 1.0)
  originKernelSpec?: OriginKernelSpec;

  // 26. AI Evaluation Framework (OAEF)
  originAiEvaluationFramework?: OriginAiEvaluationFramework;

  // 27. Mission Success Engine (MSE)
  originMissionSuccessEngineSpec?: OriginMissionSuccessEngine;
  
  // SPRINT 8 ADDITIONS
  evidenceEngine?: EvidenceEngineData;
  predictiveTimeline?: PredictiveTimelineData;
  proactiveSuggestions?: ProactiveSuggestion[];
  automatedWorkflow?: AutomatedWorkflow;
  
  // SPRINT 9 ADDITIONS
  livingMemory?: LivingMemory[];
  humanPreference?: HumanPreferenceModel;
  autonomousImprovements?: AutonomousImprovement[];
  aiPerformance?: AIPerformanceStats[];
  governanceEngine?: GovernanceEngine;
}

// SPRINT 9 INTERFACES

export interface LivingMemory {
  memoryId: string;
  context: string;
  relevanceScore: number;
  lastAccessed: string;
  entities: string[];
}

export interface HumanPreferenceModel {
  preferredUiMode: "normal" | "developer" | "business" | "family";
  verbosity: "low" | "medium" | "high";
  autoExecution: boolean;
  theme: "light" | "dark" | "system";
  workflowOptimizations: string[];
}

export interface AutonomousImprovement {
  id: string;
  area: "speed" | "quality" | "cost" | "usability";
  suggestion: string;
  priority: "high" | "medium" | "low";
  potentialImpact: string;
  isImplemented: boolean;
}

export interface AIPerformanceStats {
  aiId: string;
  aiName: string;
  qualityScore: number; // 0-100
  speedMs: number;
  costPerToken: number;
  successRate: number; // 0-100
}

export interface GovernanceEngine {
  auditLogId: string;
  complianceStatus: "Compliant" | "Needs Review" | "Violation";
  lastAuditTime: string;
  activeRules: string[];
  unifiedScore: number; // Combines Truth, Evidence, Quality
}

export interface OriginMissionSuccessEngine {
  mission: string;
  steps: {
    number: number;
    title: string;
    description: string;
    status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
  }[];
  postMission: {
    successRate: number;
    improvements: string[];
    reusableKnowledge: string[];
  };
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginAiEvaluationFramework {
  mission: string;
  categories: {
    id: string;
    name: string;
    metrics: string[];
  }[];
  evaluatedModels: {
    modelName: string;
    overallEvaluation: "Gold" | "Silver" | "Bronze" | "Review Required";
    scores: {
      categoryName: string;
      scoreValue: number;
    }[];
    missionSuccessRate: {
      domain: string;
      successRate: number;
    }[];
    advantage: string;
  }[];
  updates: {
    daily: string;
    weekly: string;
    monthly: string;
  };
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginKernelSpec {
  version: string;
  mission: string;
  modules: string[];
  priority: string[];
  rule: string;
  state: string[];
  event: string[];
  principle: string;
}

export interface OriginMissionEngineSpec {
  documentId: string;
  title: string;
  purpose: string;
  inputs: string[];
  output: string;
  missionObject: string[];
  validation: string;
  successCondition: string;
  failureCondition: string;
  api: string[];
  performance: string;
  security: string;
  logging: string;
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginSystemArchitectureBible {
  version: string;
  mission: string;
  layers: {
    number: number;
    name: string;
    components: string[];
  }[];
  coreRule: string;
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginCoreSpecification {
  version: string;
  mission: string;
  chapters: {
    number: number;
    title: string;
    description: string;
  }[];
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginBlueprint {
  id: string;
  name: string;
  mission: string;
  sections: {
    number: number;
    title: string;
    details: string[];
  }[];
  uiRule: string[];
  uxRule: string[];
  designRule: string[];
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginProactiveIntelligenceEngine {
  build: string;
  mission: string;
  triggers: string[];
  action: string;
  priority: "Critical" | "High" | "Medium" | "Low";
  notification: string;
  suggestions: string[];
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginDesignSystem {
  version: string;
  mission: string;
  philosophy: string[];
  rules: {
    category: "Visual Identity" | "Color Rules" | "Typography" | "Spacing" | "Corner Radius" | "Shadow" | "Animation" | "Interaction" | "Information" | "Mission First";
    description: string;
    details: string[];
  }[];
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginExperienceBible {
  version: string;
  mission: string;
  timeline: {
    phase: string;
    description: string;
    status: "ACHIEVED" | "PROJECTED";
    userFeeling: string;
  }[];
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginThinkingBible {
  version: string;
  mission: string;
  pipeline: {
    step: number;
    name: string;
    description: string;
    elements: string[];
    status: "COMPLETED" | "SKIPPED" | "IN_PROGRESS";
    outputLog: string;
  }[];
  finalRule: {
    title: string;
    description: string;
    isFollowed: boolean;
  };
}

export interface OriginQualityBible {
  version: string;
  qualityLevel: "Q0" | "Q1" | "Q2" | "Q3" | "Q4" | "Q5";
  q5Conditions: {
    category: "Accuracy" | "Evidence" | "Hallucination" | "Mission Success" | "UI" | "UX" | "Performance" | "Accessibility" | "Security" | "Learning";
    requirement: string;
    actualScore: string | number;
    status: "PASSED" | "WARNING" | "CRITICAL";
    auditLog: string;
  }[];
  finalRule: {
    title: string;
    status: "PASSED";
    description: string;
  };
  auditSummary: {
    overallLevel: "Q5" | "Q4" | "Q3" | "Q2" | "Q1" | "Q0";
    isReleased: boolean;
    criticalIssues: number;
    warningIssues: number;
    qualityPercentage: number;
  };
}

export interface OriginConstitution {
  version: string;
  nonNegotiablePrinciples: {
    ruleNum: number;
    title: string;
    description: string;
    complianceStatus: "PASSED" | "EXEMPT";
    howComplied: string;
  }[];
  finalRule: {
    title: string;
    complianceStatus: "PASSED";
    description: string;
  };
  auditSummary: {
    totalRulesEvaluated: number;
    rulesPassed: number;
    trustScore: number;
    isConstitutional: boolean;
  };
}

export interface IntelligencePersonalityFramework {
  factVsSpeculation: {
    facts: string[];
    speculations: string[];
    evidenceLevel: "STRONG" | "MEDIUM" | "WEAK";
    evidenceNotes: string;
  };
  optimalSolution: {
    userExpectation: string;
    optimalProposal: string;
    successProbability: number;
    successReasoning: string;
  };
  extraValue: string;
  optionsComparison: {
    optionA: string;
    optionB: string;
    comparisonMatrix: string;
    selectedBest: string;
  };
  keyRisks: string[];
  timeEfficiencyNote: string;
}

export interface IMNNode {
  id: string;
  label: string;
  type: "人" | "Vision" | "Goal" | "Mission" | "Outcome" | "Learning" | "DNA" | "Project" | "Success" | "Failure" | "Interest" | "Skill" | "Business" | "Knowledge" | "Relationship" | "Preference" | "Decision" | "Files" | "Web";
  description: string;
}

export interface IMNLink {
  source: string;
  target: string;
  label?: string;
}

export interface IntelligenceMemoryNetwork {
  nodes: IMNNode[];
  links: IMNLink[];
}
