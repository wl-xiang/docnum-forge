package auth

import (
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"

	"github.com/wl-xiang/docnum-forge/internal/model"
)

func HashPassword(password string, cost int) (string, error) {
	if cost < 4 || cost > 14 {
		cost = 10
	}
	b, err := bcrypt.GenerateFromPassword([]byte(password), cost)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func CheckPassword(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

func ValidatePasswordPolicy(pw string) *model.AppError {
	n := len([]byte(pw))
	if n < 8 {
		return model.BadRequest("密码长度至少为 8 个字符")
	}
	if n > 72 {
		return model.BadRequest("密码长度不能超过 72 字节")
	}
	return nil
}

// RandomPassword generates a crypto-random password containing letters and digits.
func RandomPassword(length int) string {
	if length < 10 {
		length = 12
	}
	const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	const symbols = "@#"
	pw := make([]byte, length)
	for i := range pw {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
		if err != nil {
			pw[i] = 'A'
			continue
		}
		pw[i] = alphabet[n.Int64()]
	}
	// Guarantee at least one digit and one symbol so basic complexity rules pass.
	dn, _ := rand.Int(rand.Reader, big.NewInt(10))
	sn, _ := rand.Int(rand.Reader, big.NewInt(int64(len(symbols))))
	pw[length-2] = byte('2' + dn.Int64()%8)
	pw[length-1] = symbols[sn.Int64()]
	return string(pw)
}

func GenerateToken() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	// UUIDv4 layout
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

type Claims struct {
	UID          int64 `json:"uid"`
	TokenVersion int64 `json:"token_version"`
	jwt.RegisteredClaims
}

type JWTManager struct {
	secret []byte
	ttl    time.Duration
}

func NewJWTManager(secret []byte, ttlHours int) *JWTManager {
	if ttlHours <= 0 {
		ttlHours = 12
	}
	return &JWTManager{secret: secret, ttl: time.Duration(ttlHours) * time.Hour}
}

func (m *JWTManager) Generate(u *model.User, now time.Time) (string, time.Time, error) {
	exp := now.Add(m.ttl)
	claims := Claims{
		UID:          u.ID,
		TokenVersion: u.TokenVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   fmt.Sprint(u.ID),
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(exp),
			Issuer:    "docnum-hub",
		},
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	s, err := tok.SignedString(m.secret)
	return s, exp, err
}

func (m *JWTManager) Parse(tokenStr string) (*Claims, error) {
	claims := &Claims{}
	t, err := jwt.ParseWithClaims(tokenStr, claims, func(t *jwt.Token) (any, error) {
		if t.Method.Alg() != "HS256" {
			return nil, errors.New("unexpected signing method")
		}
		return m.secret, nil
	}, jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer("docnum-hub"), jwt.WithExpirationRequired())
	if err != nil || !t.Valid {
		return nil, errors.New("invalid or expired token")
	}
	return claims, nil
}

// LoginLimiter implements process-level consecutive failure lockout.
type LoginLimiter struct {
	mu          sync.Mutex
	attempts    map[string]*attemptState
	maxAttempts int
	lockDur     time.Duration
}

type attemptState struct {
	count       int
	lockedUntil time.Time
}

func NewLoginLimiter(maxAttempts int, lockMinutes int) *LoginLimiter {
	if maxAttempts <= 0 {
		maxAttempts = 5
	}
	if lockMinutes <= 0 {
		lockMinutes = 5
	}
	return &LoginLimiter{
		attempts:    make(map[string]*attemptState),
		maxAttempts: maxAttempts,
		lockDur:     time.Duration(lockMinutes) * time.Minute,
	}
}

// LockedRemaining returns remaining lock duration if locked.
func (l *LoginLimiter) LockedRemaining(key string, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	st, ok := l.attempts[key]
	if !ok || st.lockedUntil.IsZero() {
		return 0
	}
	if now.After(st.lockedUntil) {
		delete(l.attempts, key)
		return 0
	}
	return st.lockedUntil.Sub(now)
}

// RecordFailure registers a failed attempt and returns whether it triggered a lock.
func (l *LoginLimiter) RecordFailure(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	st, ok := l.attempts[key]
	if !ok || (!st.lockedUntil.IsZero() && now.After(st.lockedUntil)) {
		st = &attemptState{}
		l.attempts[key] = st
	}
	st.count++
	if st.count >= l.maxAttempts {
		st.lockedUntil = now.Add(l.lockDur)
		st.count = 0
		return true
	}
	return false
}

func (l *LoginLimiter) Reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.attempts, key)
}
