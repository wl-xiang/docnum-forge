package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"strconv"
	"strings"
	"time"

	"github.com/wl-xiang/docnum-forge/internal/audit"
	"github.com/wl-xiang/docnum-forge/internal/auth"
	"github.com/wl-xiang/docnum-forge/internal/db"
	"github.com/wl-xiang/docnum-forge/internal/model"
	"github.com/wl-xiang/docnum-forge/internal/repo"
)

const SeedPassword = "test@1234"

type SeedConfigInput struct {
	Workspaces              int   `json:"workspaces"`
	UsersPerWorkspace       int   `json:"usersPerWorkspace"`
	TemplatesPerWorkspace   int   `json:"templatesPerWorkspace"`
	ApplicationsPerTemplate int   `json:"applicationsPerTemplate"`
	Seed                    int64 `json:"seed"`
}

func (in *SeedConfigInput) normalize() *model.AppError {
	if in.Workspaces == 0 {
		in.Workspaces = 2
	}
	if in.UsersPerWorkspace == 0 {
		in.UsersPerWorkspace = 5
	}
	if in.TemplatesPerWorkspace == 0 {
		in.TemplatesPerWorkspace = 2
	}
	if in.ApplicationsPerTemplate == 0 {
		in.ApplicationsPerTemplate = 30
	}
	if in.Workspaces < 1 || in.Workspaces > 5 {
		return model.BadRequest("工作区数量取值范围为 1–5")
	}
	if in.UsersPerWorkspace < 2 || in.UsersPerWorkspace > 20 {
		return model.BadRequest("每工作区用户数取值范围为 2–20")
	}
	if in.TemplatesPerWorkspace < 1 || in.TemplatesPerWorkspace > 5 {
		return model.BadRequest("每工作区模板数取值范围为 1–5")
	}
	if in.ApplicationsPerTemplate < 1 || in.ApplicationsPerTemplate > 200 {
		return model.BadRequest("每模板申请数取值范围为 1–200")
	}
	if in.Seed == 0 {
		in.Seed = time.Now().UnixNano()
	}
	return nil
}

type SeedBatchInfo struct {
	ID           int64           `json:"id"`
	CreatedBy    int64           `json:"createdBy"`
	Config       json.RawMessage `json:"config"`
	Workspaces   int             `json:"workspaces"`
	Users        int             `json:"users"`
	Templates    int             `json:"templates"`
	Applications int             `json:"applications"`
	CreatedAt    string          `json:"createdAt"`
}

type SeedStatusResponse struct {
	Enabled bool           `json:"enabled"`
	Exists  bool           `json:"exists"`
	Batches int64          `json:"batches"`
	Latest  *SeedBatchInfo `json:"latest"`
}

type SeedGenerateResult struct {
	BatchID          int64    `json:"batchId"`
	Workspaces       int      `json:"workspaces"`
	Users            int      `json:"users"`
	Templates        int      `json:"templates"`
	Applications     int      `json:"applications"`
	AvailableNumbers int64    `json:"availableNumbers"`
	ElapsedMs        int64    `json:"elapsedMs"`
	SampleAccounts   []string `json:"sampleAccounts"`
	SeedPassword     string   `json:"seedPassword"`
}

type PurgeSeedResult struct {
	DeletedBatch        int64 `json:"deletedBatch"`
	DeletedApplications int64 `json:"deletedApplications"`
	DeletedNumbers      int64 `json:"deletedNumbers"`
	DeletedSequences    int64 `json:"deletedSequences"`
	DeletedTemplates    int64 `json:"deletedTemplates"`
	DeletedMembers      int64 `json:"deletedMembers"`
	DeletedWorkspaces   int64 `json:"deletedWorkspaces"`
	DeletedUsers        int64 `json:"deletedUsers"`
}

var seedWorkspaceBases = []string{"样例·办公室", "样例·法制科", "样例·综合科", "样例·人事科", "样例·财务科"}
var seedNamePool = [][2]string{
	{"张三", "zhangsan"}, {"李四", "lisi"}, {"王五", "wangwu"}, {"赵六", "zhaoliu"},
	{"钱七", "qianqi"}, {"孙八", "sunba"}, {"周九", "zhoujiu"}, {"吴十", "wushi"},
	{"郑好", "zhenghao"}, {"王敏", "wangmin"}, {"刘洋", "liuyang"}, {"陈静", "chenjing"},
	{"杨帆", "yangfan"}, {"黄伟", "huangwei"}, {"赵敏", "zhaomin"}, {"周杰", "zhoujie"},
	{"吴倩", "wuqian"}, {"徐斌", "xubin"}, {"孙悦", "sunyue"}, {"马超", "machao"},
	{"朱婷", "zhuting"}, {"胡军", "hujun"},
}
var seedTemplatePrefixes = []string{"湘公", "湘办发", "湘政", "湘办函", "湘府"}

var seedTitlePool = []string{
	"关于开展安全生产大检查工作的通知",
	"关于印发年度工作要点的通知",
	"关于做好汛期值班值守工作的通知",
	"关于召开年度工作会议的通知",
	"关于报送年度工作总结的通知",
	"关于加强公文处理规范管理的通知",
	"关于开展保密宣传教育活动的通知",
	"关于组织业务骨干专题培训的通知",
	"关于调整内设机构职责分工的通知",
	"关于做好档案数字化归档工作的通知",
	"关于开展固定资产清查盘点的通知",
	"关于印发应急演练方案的通知",
	"关于推进政务服务事项标准化的通知",
	"关于加强经费预算执行管理的通知",
	"关于做好节假日值班安排的通知",
	"关于开展机关节能宣传周活动的通知",
	"关于规范会议文件报送流程的通知",
	"关于报送重点项目进展情况的函",
	"关于商请协助开展联合检查的函",
	"关于反馈征求意见修改情况的函",
	"关于批复购置办公设备的请示",
	"关于申请追加专项工作经费的请示",
	"关于表彰先进集体和个人的决定",
	"关于调整安全生产领导小组成员的通知",
	"关于开展网络安全隐患排查的通知",
	"关于做好春节期间安全稳定工作的通知",
	"关于推进数字化办公平台应用的通知",
	"关于开展青年干部岗位练兵的通知",
	"关于加强政府采购项目管理的通知",
	"关于报送信息宣传工作月报的函",
	"关于开展年度考核工作的预备通知",
	"关于做好新录用人员岗前培训的通知",
	"关于优化公文审核签发流程的通知",
	"关于开展制度执行情况专项检查的通知",
	"关于做好群众来信来访答复工作的通知",
}

func ptrStr(s string) *string { return &s }

func (s *Service) seedAllowed(actor *model.User) *model.AppError {
	if !s.Cfg.App.EnableSeed {
		return &model.AppError{Status: 404, Code: 404, Message: "Not Found"}
	}
	if actor == nil || !actor.IsSuperAdmin {
		return model.Forbidden("仅超级管理员可操作测试数据")
	}
	return nil
}

func parseIDList(raw string) []int64 {
	var out []int64
	_ = json.Unmarshal([]byte(raw), &out)
	seen := map[int64]bool{}
	clean := make([]int64, 0, len(out))
	for _, v := range out {
		if v > 0 && !seen[v] {
			seen[v] = true
			clean = append(clean, v)
		}
	}
	return clean
}

func seedBatchInfo(b *model.SeedBatch) *SeedBatchInfo {
	if b == nil {
		return nil
	}
	return &SeedBatchInfo{
		ID: b.ID, CreatedBy: b.CreatedBy, Config: json.RawMessage(b.Config),
		Workspaces: len(parseIDList(b.WorkspaceIDs)), Users: len(parseIDList(b.UserIDs)),
		Templates: len(parseIDList(b.TemplateIDs)), Applications: len(parseIDList(b.ApplicationIDs)),
		CreatedAt: b.CreatedAt,
	}
}

func (s *Service) SeedStatus(ctx context.Context, actor *model.User) (*SeedStatusResponse, *model.AppError) {
	if ae := s.seedAllowed(actor); ae != nil {
		return nil, ae
	}
	n, err := repo.CountSeedBatches(ctx, s.DB.Read)
	if err != nil {
		return nil, model.Internal(err)
	}
	latest, err := repo.LatestSeedBatch(ctx, s.DB.Read)
	if err != nil {
		return nil, model.Internal(err)
	}
	return &SeedStatusResponse{Enabled: true, Exists: n > 0, Batches: n, Latest: seedBatchInfo(latest)}, nil
}

func (s *Service) GenerateSeed(ctx context.Context, actor *model.User, in SeedConfigInput) (*SeedGenerateResult, *model.AppError) {
	if ae := s.seedAllowed(actor); ae != nil {
		return nil, ae
	}
	if ae := in.normalize(); ae != nil {
		return nil, ae
	}
	s.seedMu.Lock()
	defer s.seedMu.Unlock()

	// Pre-hash test password outside the transaction (no bcrypt inside tx).
	pwhash, err := auth.HashPassword(SeedPassword, s.Cfg.Auth.BcryptCost)
	if err != nil {
		return nil, model.Internal(err)
	}
	hashMap := map[string]string{SeedPassword: pwhash}

	rng := rand.New(rand.NewSource(in.Seed))
	start := time.Now()
	realNow := time.Now()

	var batchID int64
	counts := struct{ users, templates, apps int }{}
	var availableNums int64
	sampleAccounts := []string{}

	err = s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		existingBatches, err := repo.CountSeedBatches(tctx, q)
		if err != nil {
			return err
		}
		if existingBatches > 0 {
			return model.Conflict("已存在未清除的测试数据批次，请先清除后再生成")
		}

		// 先落批次行以取得 batchID，随后给本次生成的所有实体打上测试数据标记。
		cfgJSON, _ := json.Marshal(in)
		batch := &model.SeedBatch{
			CreatedBy: actor.ID, Config: string(cfgJSON),
			WorkspaceIDs: "[]", UserIDs: "[]", TemplateIDs: "[]", ApplicationIDs: "[]",
			CreatedAt: utcStr(realNow),
		}
		bid, err := repo.InsertSeedBatch(tctx, q, batch)
		if err != nil {
			return err
		}
		batchID = bid

		seedCtx := withHashMap(tctx, hashMap)
		var wsIDs, userIDs, tplIDs, appIDs []int64

		// 名称随机化：每次生成都从名称池中随机抽取工作区名与用户名，
		// 避免多批测试数据名称雷同、难以区分。
		wsPool := append([]string(nil), seedWorkspaceBases...)
		rng.Shuffle(len(wsPool), func(i, j int) { wsPool[i], wsPool[j] = wsPool[j], wsPool[i] })
		namePool := append([][2]string(nil), seedNamePool...)
		rng.Shuffle(len(namePool), func(i, j int) { namePool[i], namePool[j] = namePool[j], namePool[i] })

		// 1. Seed super admin account (record only if newly created by us).
		seedAdminUsername := "seed_admin"
		if existing, err := repo.GetUserByUsername(tctx, q, seedAdminUsername); err != nil {
			return err
		} else if existing != nil {
			seedAdminUsername = fmt.Sprintf("seed_admin_%d", realNow.Unix()%100000)
		}
		seedAdminUser, ae := s.CreateUser(seedCtx, actor, CreateUserInput{
			Username: seedAdminUsername, DisplayName: "样例超管", Password: SeedPassword, IsSuperAdmin: true,
		})
		if ae != nil {
			return ae
		}
		userIDs = append(userIDs, seedAdminUser.ID)
		counts.users++
		sampleAccounts = append(sampleAccounts, seedAdminUsername)

		for k := 0; k < in.Workspaces; k++ {
			// Choose a non-colliding workspace name starting from planned base.
			baseName := wsPool[k%len(wsPool)]
			wsName := baseName
			if byName, err := repo.GetWorkspaceByName(tctx, q, wsName); err != nil {
				return err
			} else if byName != nil {
				wsName = fmt.Sprintf("%s（样例%d）", baseName, realNow.Unix()%1000)
			}
			ws, wae := s.CreateWorkspace(seedCtx, actor, WorkspaceInput{Name: &wsName, Description: ptrStr("测试数据生成器自动创建的样例工作区")})
			if wae != nil {
				return wae
			}
			wsIDs = append(wsIDs, ws.ID)
			wsAccess := &model.WorkspaceAccess{Workspace: *ws, Role: model.RoleSuperAdmin, IsAdmin: true}

			wsUsers := make([]*model.User, 0, in.UsersPerWorkspace)
			for uIdx := 0; uIdx < in.UsersPerWorkspace; uIdx++ {
				np := namePool[(k*in.UsersPerWorkspace+uIdx)%len(namePool)]
				cnName, py := np[0], np[1]
				uname := "seed_" + py
				if k > 0 {
					uname = fmt.Sprintf("seed_%s_%d", py, k+1)
				}
				if exist, err := repo.GetUserByUsername(tctx, q, uname); err != nil {
					return err
				} else if exist != nil {
					uname = fmt.Sprintf("seed_%s_%d", py, realNow.UnixNano()%100000)
				}
				u, uae := s.CreateUser(seedCtx, actor, CreateUserInput{
					Username: uname, DisplayName: cnName, Password: SeedPassword, IsSuperAdmin: false,
				})
				if uae != nil {
					return uae
				}
				mRole := model.RoleMember
				if uIdx == 0 {
					mRole = model.RoleWorkspaceAdmin
				}
				if _, mae := s.AddMember(seedCtx, actor, ws.ID, MemberInput{UserID: u.ID, Role: mRole}); mae != nil {
					return mae
				}
				wsUsers = append(wsUsers, u)
				userIDs = append(userIDs, u.ID)
				counts.users++
				if k == 0 && uIdx < 3 {
					sampleAccounts = append(sampleAccounts, uname)
				}
			}
			wsAdmin := wsUsers[0]

			for tIdx := 0; tIdx < in.TemplatesPerWorkspace; tIdx++ {
				prefix := seedTemplatePrefixes[tIdx%len(seedTemplatePrefixes)]
				tplName := fmt.Sprintf("样例·%s〔2026〕□号", prefix)
				tpl, tae := s.CreateTemplate(seedCtx, actor, wsAccess, TemplateInput{
					Name: tplName,
					Blocks: []model.Block{
						{Type: "text", Value: prefix + "〔"},
						{Type: "year", Value: "2026"},
						{Type: "text", Value: "〕"},
						{Type: "number"},
						{Type: "text", Value: "号"},
					},
					PadWidth: 0, MaxNumber: 0,
				})
				if tae != nil {
					return tae
				}
				tplIDs = append(tplIDs, tpl.ID)
				counts.templates++

				n := in.ApplicationsPerTemplate
				type pendingItem struct {
					app       *model.Application
					applicant *model.User
					appliedT  time.Time
				}
				items := make([]pendingItem, 0, n)
				for i := 0; i < n; i++ {
					applicant := wsUsers[rng.Intn(len(wsUsers))]
					// Apply time in last 90 days (4..89 days ago + random time of day, so approved 1-3d later is also <= now).
					daysAgo := 4 + rng.Intn(86)
					dayStart := time.Date(realNow.Year(), realNow.Month(), realNow.Day()-daysAgo, 0, 0, 0, 0, time.UTC)
					appliedT := dayStart.Add(time.Duration(rng.Intn(10*60)) * time.Minute).Add(9 * time.Hour)
					title := seedTitlePool[rng.Intn(len(seedTitlePool))]
					remark := ""
					if rng.Intn(5) == 0 {
						remark = "急件，请优先审核"
					}
					applyCtx := withClock(seedCtx, appliedT)
					seedAbs := in.Seed
					if seedAbs < 0 {
						seedAbs = -seedAbs
					}
					idem := fmt.Sprintf("seed-%d-%d-%d-%d", seedAbs%1_000_000_000, tpl.ID, i, rng.Int63n(1_000_000))
					app, aae := s.Apply(applyCtx, applicant, wsAccess, ApplyInput{TemplateID: tpl.ID, Title: title, Remark: remark}, idem)
					if aae != nil {
						return aae
					}
					items = append(items, pendingItem{app: app, applicant: applicant, appliedT: appliedT})
					appIDs = append(appIDs, app.ID)
					counts.apps++
				}

				// Target distribution: 60% approved / 20% pending / 10% rejected / 10% cancelled.
				approvedN := int(math.Round(0.6 * float64(n)))
				rejectedN := int(math.Round(0.1 * float64(n)))
				cancelledN := int(math.Round(0.1 * float64(n)))
				pendingN := n - approvedN - rejectedN - cancelledN
				for pendingN < 0 {
					if approvedN > 0 {
						approvedN--
					} else if rejectedN > 0 {
						rejectedN--
					} else {
						cancelledN--
					}
					pendingN++
				}
				targets := make([]string, 0, n)
				for i := 0; i < approvedN; i++ {
					targets = append(targets, model.StatusApproved)
				}
				for i := 0; i < rejectedN; i++ {
					targets = append(targets, model.StatusRejected)
				}
				for i := 0; i < cancelledN; i++ {
					targets = append(targets, model.StatusCancelled)
				}
				for i := 0; i < pendingN; i++ {
					targets = append(targets, model.StatusPending)
				}
				rng.Shuffle(n, func(i, j int) { targets[i], targets[j] = targets[j], targets[i] })

				for i, it := range items {
					reviewT := it.appliedT.Add(time.Duration(24+rng.Intn(49)) * time.Hour) // 1–3 days later
					rctx := withClock(seedCtx, reviewT)
					switch targets[i] {
					case model.StatusApproved:
						if _, ae := s.ApproveApplication(rctx, wsAdmin, wsAccess, it.app.ID, "同意"); ae != nil {
							return ae
						}
					case model.StatusRejected:
						if _, ae := s.RejectApplication(rctx, wsAdmin, wsAccess, it.app.ID, "退回修改后重新报送"); ae != nil {
							return ae
						}
					case model.StatusCancelled:
						if _, ae := s.CancelApplication(rctx, it.applicant, wsAccess, it.app.ID); ae != nil {
							return ae
						}
					}
				}
			}
		}

		// Count available numbers inside the same transaction.
		var avail int64
		if err := q.QueryRowContext(tctx, `SELECT COUNT(*) FROM document_numbers WHERE status='available'`).Scan(&avail); err != nil {
			return err
		}
		availableNums = avail

		// Record exact created IDs (created_by = real operator, never seed admin).
		marshal := func(v []int64) string {
			if v == nil {
				return "[]"
			}
			b, _ := json.Marshal(v)
			return string(b)
		}
		b := &model.SeedBatch{
			CreatedBy: actor.ID, Config: string(cfgJSON),
			WorkspaceIDs: marshal(wsIDs), UserIDs: marshal(userIDs),
			TemplateIDs: marshal(tplIDs), ApplicationIDs: marshal(appIDs),
			CreatedAt: utcStr(realNow),
		}
		b.ID = batchID
		// 给本次生成的工作区、用户、模板与申请统一打上测试数据标记（seed_batch_id），
		// 前端据此在各类列表中展示「测试」标记。
		if err := repo.MarkSeedEntities(tctx, q, batchID, wsIDs, userIDs, tplIDs, appIDs); err != nil {
			return err
		}
		if err := repo.UpdateSeedBatch(tctx, q, b); err != nil {
			return err
		}

		aid := actor.ID
		return s.auditQ(tctx, q, audit.Entry{
			ActorID: &aid, Action: audit.SystemSeedData, TargetType: "seed_batch", TargetID: &bid,
			Detail: map[string]any{
				"batchId": bid, "workspaces": len(wsIDs), "users": len(userIDs), "templates": len(tplIDs),
				"applications": len(appIDs), "availableNumbers": avail, "config": in,
			},
		})
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return &SeedGenerateResult{
		BatchID: batchID, Workspaces: in.Workspaces, Users: counts.users,
		Templates: counts.templates, Applications: counts.apps,
		AvailableNumbers: availableNums, ElapsedMs: time.Since(start).Milliseconds(),
		SampleAccounts: sampleAccounts, SeedPassword: SeedPassword,
	}, nil
}

func (s *Service) PurgeSeed(ctx context.Context, actor *model.User, batchID int64) (*PurgeSeedResult, *model.AppError) {
	if ae := s.seedAllowed(actor); ae != nil {
		return nil, ae
	}
	s.seedMu.Lock()
	defer s.seedMu.Unlock()

	out := &PurgeSeedResult{}
	err := s.tx(ctx, func(tctx context.Context, q db.Querier) error {
		var b *model.SeedBatch
		var err error
		if batchID > 0 {
			b, err = repo.GetSeedBatchByID(tctx, q, batchID)
		} else {
			b, err = repo.LatestSeedBatch(tctx, q)
		}
		if err != nil {
			return err
		}
		if b == nil {
			return model.NotFound("测试数据批次不存在或已清除")
		}

		wsIDs := parseIDList(b.WorkspaceIDs)
		userIDs := parseIDList(b.UserIDs)
		tplIDs := parseIDList(b.TemplateIDs)
		appIDs := parseIDList(b.ApplicationIDs)

		// Safety guards: refuse to purge if non-batch real data got mixed into batch entities.
		if len(wsIDs) > 0 && len(userIDs) > 0 {
			for _, wid := range wsIDs {
				mixed, err := repo.WorkspaceHasNonSeedMembers(tctx, q, wid, userIDs)
				if err != nil {
					return err
				}
				if mixed {
					return model.Conflict("测试工作区内存在非本批次成员（可能有真实用户被加入），为保护真实数据已拒绝清除，请先手动移出")
				}
			}
			// Templates inside batch workspaces not in tplIDs.
			allTplIDs, err := repo.ListAllTemplateIDsInWorkspaces(tctx, q, wsIDs)
			if err != nil {
				return err
			}
			inBatchTpl := map[int64]bool{}
			for _, id := range tplIDs {
				inBatchTpl[id] = true
			}
			for _, id := range allTplIDs {
				if !inBatchTpl[id] {
					return model.Conflict("测试工作区内存在批次外创建的模板，为保护真实数据已拒绝清除")
				}
			}
			// Applications under batch templates not in appIDs.
			outsideTplApps, err := repo.CountApplicationsByIDsOutside(tctx, q, tplIDs, appIDs)
			if err != nil {
				return err
			}
			if outsideTplApps > 0 {
				return model.Conflict(fmt.Sprintf("测试模板下存在 %d 条非本批次创建的申请记录，为保护真实数据已拒绝清除", outsideTplApps))
			}
			// Applications of batch users outside batch.
			outsideUserApps, err := repo.CountApplicationsByApplicantOutside(tctx, q, userIDs, appIDs)
			if err != nil {
				return err
			}
			if outsideUserApps > 0 {
				return model.Conflict("本批次用户名下存在批次外的申请记录（可能被用于真实业务），为保护真实数据已拒绝清除")
			}
			// Check memberships outside batch workspaces for batch users.
			phU, argsU := idsPlaceholder(userIDs)
			phW, argsW := idsPlaceholder(wsIDs)
			var outsideMem int64
			qargs := append(append([]any{}, argsU...), argsW...)
			if err := q.QueryRowContext(tctx, `SELECT COUNT(*) FROM workspace_members WHERE user_id IN (`+phU+`) AND workspace_id NOT IN (`+phW+`)`, qargs...).Scan(&outsideMem); err != nil {
				return err
			}
			if outsideMem > 0 {
				return model.Conflict("本批次用户已被加入批次外的工作区，为保护工作区成员数据已拒绝清除，请先手动移出")
			}
		}

		// Delete in exact dependency order (§3.10.5).
		var err2 error
		if out.DeletedApplications, err2 = repo.DeleteApplicationsByIDs(tctx, q, appIDs); err2 != nil {
			return err2
		}
		if out.DeletedNumbers, err2 = repo.DeleteNumbersByTemplates(tctx, q, tplIDs); err2 != nil {
			return err2
		}
		if out.DeletedSequences, err2 = repo.DeleteSequencesByTemplates(tctx, q, tplIDs); err2 != nil {
			return err2
		}
		if out.DeletedTemplates, err2 = repo.DeleteTemplatesByIDs(tctx, q, tplIDs); err2 != nil {
			return err2
		}
		if out.DeletedMembers, err2 = repo.DeleteMembersByWorkspaceAndUsers(tctx, q, wsIDs, userIDs); err2 != nil {
			return err2
		}
		if out.DeletedWorkspaces, err2 = repo.DeleteWorkspacesByIDs(tctx, q, wsIDs); err2 != nil {
			return err2
		}
		if out.DeletedUsers, err2 = repo.DeleteUsersByIDs(tctx, q, userIDs); err2 != nil {
			return err2
		}
		if err2 := repo.DeleteSeedBatchByID(tctx, q, b.ID); err2 != nil {
			return err2
		}
		out.DeletedBatch = 1

		aid := actor.ID
		tid := b.ID
		return s.auditQ(tctx, q, audit.Entry{
			ActorID: &aid, Action: audit.SystemPurgeSeed, TargetType: "seed_batch", TargetID: &tid,
			Detail: map[string]any{
				"batchId": b.ID, "applications": out.DeletedApplications, "numbers": out.DeletedNumbers,
				"templates": out.DeletedTemplates, "workspaces": out.DeletedWorkspaces, "users": out.DeletedUsers,
			},
		})
	})
	if err != nil {
		return nil, model.WrapError(err)
	}
	return out, nil
}

func idsPlaceholder(ids []int64) (string, []any) {
	ph := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, v := range ids {
		ph[i] = "?"
		args[i] = v
	}
	return strings.Join(ph, ","), args
}

var _ = strconv.Itoa
