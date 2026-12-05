package ops

import "strings"

// errorHints maps common low-level network and timeout errors to an
// explanation for operators. Matching is by substring of the error text.
var errorHints = []struct{ match, hint string }{
	{"download stalled", ""},
	{"context deadline exceeded", "操作超时：在规定时间内没有完成，常见原因是外网下载过慢或目标主机无响应"},
	{"Client.Timeout", "HTTP 请求超时：常见原因是外网下载过慢，可在「系统设置 → 下载代理」中配置代理"},
	{"i/o timeout", "网络连接超时：请检查网络连通性与防火墙"},
	{"connection refused", "连接被拒绝：目标服务未启动或端口未开放"},
	{"no such host", "域名解析失败：请检查 DNS 配置"},
	{"connection reset by peer", "连接被对端重置：可能是网络中断或代理拒绝"},
	{"x509: certificate", "TLS 证书校验失败：请检查证书或代理是否劫持了 HTTPS"},
	{"Proxy Authentication Required", "代理认证失败：请检查下载代理的用户名与密码"},
	{"context canceled", "=任务已被取消"},
}

// Explain appends a plain-language hint to a raw error message when it
// matches a known low-level failure ("" stays "").
func Explain(msg string) string {
	if msg == "" {
		return ""
	}
	for _, h := range errorHints {
		if strings.Contains(msg, h.match) {
			if h.hint == "" || strings.Contains(msg, h.hint) {
				return msg
			}
			if strings.HasPrefix(h.hint, "=") {
				return strings.TrimPrefix(h.hint, "=") // the raw text adds nothing
			}
			return h.hint + "（原始错误：" + msg + "）"
		}
	}
	return msg
}
