package com.manasvifoods.canteen;

import com.manasvifoods.canteen.config.AppProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;

@SpringBootApplication(exclude = {DataSourceAutoConfiguration.class})
@EnableConfigurationProperties(AppProperties.class)
public class CanteenBackendApplication {

  public static void main(String[] args) {
    SpringApplication.run(CanteenBackendApplication.class, args);
  }
}
