import { createElectronPlatform } from './electron'
import { webPlatform } from './web'
import type { Platform } from './types'

export type { AppInfo, CacheAnomaly, CiRun, CiRunList, Commit, CommitCi, CommitDetail, History, HistorySource, CommitPr, ContentSearchRequest, ContentSearchResult, FileRead, FileWriteResult, DogfoodResult, GitHubRepo, GitLabAccounts, GitLabHostAuth, DogfoodStatus, Issue, IssueList, IssueQuery, PullRequest, PullRequestList, DraftReviewRequest, DraftReviewResult, ReviewComment, Platform, ProjectDetection, RepoState, RepoStats, RepoWorkflow, SetupResult } from './types'

/** Picks the implementation at runtime; UI code should only import `platform` from here. */
export const platform: Platform = window.electronAPI
  ? createElectronPlatform(window.electronAPI)
  : webPlatform
