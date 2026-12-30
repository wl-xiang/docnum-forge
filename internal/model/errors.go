package model

import (
	"errors"
	"net/http"
	"strings"
)

type AppError struct {
	Status  int
	Code    int
	Message string
	Cause   error
}

func (e *AppError) Error() string {
	if e.Cause != nil {
		return e.Message + ": " + e.Cause.Error()
	}
	return e.Message
}

func (e *AppError) Unwrap() error { return e.Cause }

func NewAppError(status int, msg string) *AppError {
	return &AppError{Status: status, Code: status, Message: msg}
}

func BadRequest(msg string) *AppError   { return NewAppError(http.StatusBadRequest, msg) }
func Unauthorized(msg string) *AppError { return NewAppError(http.StatusUnauthorized, msg) }
func Forbidden(msg string) *AppError    { return NewAppError(http.StatusForbidden, msg) }
func NotFound(msg string) *AppError     { return NewAppError(http.StatusNotFound, msg) }
func Conflict(msg string) *AppError     { return NewAppError(http.StatusConflict, msg) }
func TooMany(msg string) *AppError      { return NewAppError(http.StatusTooManyRequests, msg) }
func Internal(err error) *AppError {
	return &AppError{Status: http.StatusInternalServerError, Code: http.StatusInternalServerError, Message: "服务器内部错误，请稍后重试", Cause: err}
}

// WrapError maps unknown/sqlite errors to AppError, translating unique constraint violations.
func WrapError(err error) *AppError {
	if err == nil {
		return nil
	}
	var ae *AppError
	if errors.As(err, &ae) {
		return ae
	}
	msg := err.Error()
	if strings.Contains(msg, "UNIQUE constraint failed") {
		switch {
		case strings.Contains(msg, "users.username"):
			return Conflict("用户账号已存在")
		case strings.Contains(msg, "workspaces.name"):
			return Conflict("工作区名称已存在")
		case strings.Contains(msg, "number_templates.workspace_id, number_templates.name"):
			return Conflict("同一工作区内模板名称已存在")
		case strings.Contains(msg, "document_numbers"):
			return Conflict("序号已被占用（并发冲突）")
		default:
			return Conflict("记录已存在，违反唯一约束")
		}
	}
	return Internal(err)
}
