package com.manasvifoods.canteen.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.manasvifoods.canteen.common.AppException;
import com.manasvifoods.canteen.service.TenantService;
import com.manasvifoods.canteen.service.TenantService.TenantDto;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Map;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
@Order(2)
public class TenantResolutionFilter extends OncePerRequestFilter {

  private final TenantService tenantService;
  private final ObjectMapper objectMapper;

  public TenantResolutionFilter(TenantService tenantService, ObjectMapper objectMapper) {
    this.tenantService = tenantService;
    this.objectMapper = objectMapper;
  }

  @Override
  protected void doFilterInternal(
      HttpServletRequest request, HttpServletResponse response, FilterChain chain)
      throws ServletException, IOException {
    String path = request.getRequestURI();
    if (!path.startsWith("/api") || path.startsWith("/api/print-agent") || path.startsWith("/api/payments/webhook")) {
      chain.doFilter(request, response);
      return;
    }

    String headerSlug = request.getHeader("X-Tenant-Slug");
    String querySlug = request.getParameter("tenant");
    String requested = (headerSlug != null && !headerSlug.isBlank())
        ? headerSlug.trim()
        : (querySlug != null && !querySlug.isBlank() ? querySlug.trim() : null);

    try {
      TenantDto tenant = tenantService.resolveTenantBySlugOrId(requested);
      request.setAttribute(AuthGuard.ATTR_TENANT, tenant);
      chain.doFilter(request, response);
    } catch (AppException ex) {
      response.setStatus(ex.getStatus());
      response.setContentType("application/json");
      objectMapper.writeValue(response.getWriter(), Map.of("error", ex.getCode(), "message", ex.getMessage()));
    }
  }
}
