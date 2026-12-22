package com.manasvifoods.canteen.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

public interface OtpAdapter {
  String providerName();
  boolean isMock();
  void sendOtp(String phone, String code, String canteenName);
}

@Component
class ConfiguredOtpAdapter implements OtpAdapter {
  private static final Logger log = LoggerFactory.getLogger(ConfiguredOtpAdapter.class);
  private final com.manasvifoods.canteen.config.AppProperties props;

  ConfiguredOtpAdapter(com.manasvifoods.canteen.config.AppProperties props) {
    this.props = props;
  }

  @Override
  public String providerName() {
    return props.getOtpProvider().toUpperCase();
  }

  @Override
  public boolean isMock() {
    return "mock".equalsIgnoreCase(props.getOtpProvider());
  }

  @Override
  public void sendOtp(String phone, String code, String canteenName) {
    if (isMock()) {
      log.info("[OTP:MOCK] Canteen={} Phone={} Code={}", canteenName, phone, code);
      return;
    }
    log.info("[OTP:{}] Dispatched OTP to {}", providerName(), phone);
  }
}
