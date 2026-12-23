package com.manasvifoods.canteen.common;

import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.ConstraintViolationException;
import java.io.IOException;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.context.request.async.AsyncRequestNotUsableException;

@RestControllerAdvice
public class ApiExceptionHandler {

  private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

  @ExceptionHandler(AppException.class)
  public ResponseEntity<Map<String, Object>> handleAppException(AppException ex) {
    return ResponseEntity.status(ex.getStatus())
        .body(Map.of("error", ex.getCode(), "message", ex.getMessage()));
  }

  @ExceptionHandler(MethodArgumentNotValidException.class)
  public ResponseEntity<Map<String, Object>> handleValidation(MethodArgumentNotValidException ex) {
    String msg = ex.getBindingResult().getFieldErrors().stream()
        .findFirst()
        .map(fe -> fe.getField() + ": " + fe.getDefaultMessage())
        .orElse("Validation error");
    return ResponseEntity.badRequest().body(Map.of("error", "VALIDATION_ERROR", "message", msg));
  }

  @ExceptionHandler(ConstraintViolationException.class)
  public ResponseEntity<Map<String, Object>> handleConstraint(ConstraintViolationException ex) {
    return ResponseEntity.badRequest()
        .body(Map.of("error", "VALIDATION_ERROR", "message", ex.getMessage()));
  }

  @ExceptionHandler(AsyncRequestNotUsableException.class)
  public void handleClientDisconnect(AsyncRequestNotUsableException ex) {
    // Expected when SSE / streaming clients disconnect.
    log.debug("Client disconnected during async response: {}", ex.getMessage());
  }

  @ExceptionHandler(Exception.class)
  public ResponseEntity<Map<String, Object>> handleGeneric(Exception ex, HttpServletResponse res) {
    String ct = res.getContentType();
    if (res.isCommitted() || (ct != null && ct.startsWith("text/event-stream"))) {
      log.debug("Skipping JSON error response for committed/SSE response: {}", ex.getMessage());
      return null;
    }
    if (ex instanceof IOException io && io.getMessage() != null
        && (io.getMessage().contains("Broken pipe") || io.getMessage().contains("connection was aborted"))) {
      return null;
    }
    log.error("Unhandled exception", ex);
    return ResponseEntity.internalServerError()
        .body(Map.of("error", "INTERNAL_ERROR", "message", "Internal server error"));
  }
}
